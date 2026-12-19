import AppKit
import WebKit

// Finder and other destinations need file URLs on the dragging pasteboard.
// The web view supplies only IDs, never a path or a command to start a drag.
@MainActor
final class MaterialDragSource: NSObject, NSDraggingSource {
    private var press:NSEvent?
    private var requested = false
    func cancel() { press = nil }
    #if TESTING
    var testItems:(([NSDraggingItem])->Void)?
    #endif

    func track(_ event:NSEvent, in app:App) {
        guard let view = app.ui, app.current == nil, app.window.attachedSheet == nil,
              view.materialBatch.isEmpty, let target = view.materialTarget else {
            press = nil
            return
        }
        switch event.type {
        case .leftMouseDown:
            requested = false
            let point = view.materialPoint(event)
            press = target.contains(point) && !event.modifierFlags.contains(.control) ? event : nil
        case .leftMouseUp:
            press = nil
        case .leftMouseDragged:
            guard let down = press, !requested else { return }
            let start = view.materialPoint(down), p = view.materialPoint(event)
            guard hypot(p.x-start.x,p.y-start.y) >= 4 else { return }
            requested = true
            let project = view.materialProject
            view.callAsyncJavaScript("return document.querySelector('.materials')?.dragAt(x,y)",
                                     arguments:["x":start.x,"y":start.y],in:nil,in:.page) { [weak self, weak app] result in
                guard let self, let app, self.press === down, app.current == nil,
                      app.window.attachedSheet == nil, view.materialProject == project,
                      view.materialBatch.isEmpty, view.materialTarget != nil else { return }
                self.press = nil
                guard case .success(let value) = result, let ids = value as? [String], !ids.isEmpty else { return }
                do {
                    let files = try app.vault.materialFiles(project)
                    var selected = try files.selected(ids)
                    // Keep the item under the pointer at the front of the stack.
                    if let index = selected.firstIndex(where:{ $0.id == ids.first }) { selected.swapAt(0,index) }
                    let urls = try selected.map { try $0.resolve().absoluteURL }
                    self.begin(urls,with:event,in:view)
                } catch {
                    app.send("materialError",["message":error.localizedDescription])
                }
            }
        default: break
        }
    }

    private func begin(_ urls:[URL], with event:NSEvent, in view:Desktop) {
        let point = view.convert(event.locationInWindow,from:nil)
        let items = urls.enumerated().map { index,url in
            let item = NSDraggingItem(pasteboardWriter:url as NSURL)
            let icon = NSWorkspace.shared.icon(forFile:url.path)
            let offset = CGFloat(min(index,3))*3
            item.setDraggingFrame(NSRect(x:point.x-16+offset,y:point.y-16+offset,width:32,height:32),contents:icon)
            return item
        }
        #if TESTING
        if let testItems { testItems(items); return }
        #endif
        guard NSEvent.pressedMouseButtons & 1 != 0 else { return }
        let session = view.beginDraggingSession(with:items,event:event,source:self)
        session.draggingFormation = .stack
    }

    func draggingSession(_ session:NSDraggingSession, sourceOperationMaskFor context:NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? .copy : []
    }
}
