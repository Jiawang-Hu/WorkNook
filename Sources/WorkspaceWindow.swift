import AppKit

// The workspace and remote pages are siblings. A hidden browser can still have
// outstanding focus requests, even after AppKit has cleared its responder.
@MainActor
protocol BrowserSurface: AnyObject {}

// The system can return the foreground to Nook before AppKit updates
// isActive, or send the two notifications in the opposite order.
enum WindowActivation {
    case wait, requestApplication, restoreWindow, ready

    static func next(frontmost: Bool, active: Bool, key: Bool, userClick: Bool) -> Self {
        if !frontmost && !userClick { return .wait }
        if !active || !frontmost { return .requestApplication }
        return key ? .ready : .restoreWindow
    }
}

final class WorkspaceWindow: NSWindow {
    weak var workspace: NSView?

    @discardableResult
    override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
        var view = responder as? NSView
        while let candidate = view {
            if candidate is BrowserSurface {
                guard candidate.window === self, !candidate.isHiddenOrHasHiddenAncestor else { return false }
                break
            }
            view = candidate.superview
        }
        return super.makeFirstResponder(responder)
    }

    func focusWorkspace(repairWebFocus: Bool = false) {
        guard let workspace, workspace.window === self, !workspace.isHiddenOrHasHiddenAncestor,
              attachedSheet == nil, NSApp.modalWindow == nil else { return }
        if let view = firstResponder as? NSView, view.isDescendant(of:workspace) {
            // Re-enter WebKit only when the document itself reported lost
            // focus. Repeated clicks must preserve selections and marked text.
            guard repairWebFocus, makeFirstResponder(nil) else { return }
        }
        makeFirstResponder(workspace)
    }

    @discardableResult
    func restoreWindowActivation(userClick: Bool = false) -> Bool {
        guard isVisible, !ignoresMouseEvents, !isMiniaturized, isOnActiveSpace, !NSApp.isHidden,
              attachedSheet == nil, NSApp.modalWindow == nil else { return false }
        if !userClick, let other = NSApp.keyWindow, other !== self, other.isVisible { return false }
        let app = NSRunningApplication.current
        let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
        let key = isKeyWindow && NSApp.keyWindow === self && isMainWindow
        switch WindowActivation.next(frontmost:frontmost,active:NSApp.isActive,key:key,userClick:userClick) {
        case .wait: return false
        case .requestApplication:
            // Ask at the application level even if AppKit still believes it
            // is active. A window-only request cannot restore that handoff.
            app.activate(options:[])
            if !NSApp.isActive { NSApp.activate() }
            if userClick { makeKeyAndOrderFront(nil) }
            return false
        case .restoreWindow:
            makeKeyAndOrderFront(nil)
            if !isMainWindow { makeMain() }
            return isKeyWindow
        case .ready: return true
        }
    }

    @discardableResult
    func restoreWorkspaceInput(documentLostFocus: Bool = false) -> Bool {
        guard restoreWindowActivation(), let workspace else { return false }
        focusWorkspace(repairWebFocus:documentLostFocus)
        return (firstResponder as? NSView)?.isDescendant(of:workspace) == true
    }

    func handleWorkspaceClick(at point: NSPoint) {
        restoreWindowActivation(userClick:true)
        guard let workspace, let parent = contentView?.superview,
              let hit = contentView?.hitTest(parent.convert(point,from:nil)),
              hit.isDescendant(of:workspace), attachedSheet == nil, NSApp.modalWindow == nil else { return }
        focusWorkspace()
    }

    func hidePage(_ page: NSView, blur: () -> Void = {}) {
        page.isHidden = true
        blur()
        // Keep the live browser in BrowserProfile, outside this window's key
        // view loop. Showing the mailbox reattaches the same view.
        page.removeFromSuperview()
        focusWorkspace()
    }
}
