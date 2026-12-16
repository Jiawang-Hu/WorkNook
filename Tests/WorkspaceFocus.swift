import AppKit

// AppKit-only unit checks. No WebKit, browser processes, workspace data or visible windows.
private class Control: NSView {
    override var acceptsFirstResponder: Bool { true }
    private(set) var focusCount = 0
    override func becomeFirstResponder() -> Bool {
        focusCount += 1
        return super.becomeFirstResponder()
    }
}
private final class Page: Control, BrowserSurface {}

@main
struct WorkspaceFocusTests {
    static func checkAuthorizationReturn() {
        // Simulate both orders of app activation and foreground handoff.
        for active in [true,false] {
            for key in [true,false] {
                precondition(WindowActivation.next(frontmost:false,active:active,key:key,userClick:false) == .wait,
                             "foreground belongs to the permission prompt or another app")
                precondition(WindowActivation.next(frontmost:false,active:active,key:key,userClick:true) == .requestApplication,
                             "an explicit click must recover stale application state")
                precondition(WindowActivation.next(frontmost:true,active:false,key:key,userClick:false) == .requestApplication,
                             "system returned focus but AppKit had not activated yet")
            }
        }
        precondition(WindowActivation.next(frontmost:true,active:true,key:false,userClick:false) == .restoreWindow)
        precondition(WindowActivation.next(frontmost:true,active:true,key:true,userClick:true) == .ready)
    }

    @MainActor
    static func main() {
        checkAuthorizationReturn()
        NSApplication.shared.setActivationPolicy(.prohibited)
        let frame = NSRect(x:0,y:0,width:640,height:400)
        let window = WorkspaceWindow(contentRect:frame,styleMask:[.titled,.fullSizeContentView],backing:.buffered,defer:false)
        let local = Control(frame:frame)
        window.contentView!.addSubview(local)
        window.workspace = local
        let field = Control(frame:NSRect(x:5,y:5,width:60,height:30))
        local.addSubview(field)
        let page = Page(frame:NSRect(x:200,y:0,width:440,height:300))
        let browser = Control(frame:page.bounds)
        page.addSubview(browser)
        let localPoint = NSPoint(x:20,y:20)
        for _ in 0..<30 {
            window.contentView!.addSubview(page)
            page.isHidden = false
            precondition(window.makeFirstResponder(browser))
            window.handleWorkspaceClick(at:NSPoint(x:300,y:50))
            precondition(window.firstResponder === browser,"page click taken by workspace")
            window.hidePage(page) {
                precondition(!window.makeFirstResponder(page),"hidden page took focus during blur")
                // Model a browser blur which has already dropped the responder.
                _ = window.makeFirstResponder(nil)
            }
            precondition(page.window == nil && page.superview == nil,"background page still attached")
            precondition(window.firstResponder === local,"workspace did not get keyboard back")
            precondition(!window.makeFirstResponder(browser),"hidden browser took keyboard focus")
            precondition(window.firstResponder === local)
            _ = window.makeFirstResponder(nil)
            window.handleWorkspaceClick(at:localPoint)
            precondition(window.firstResponder === local,"click did not restore focus")
            precondition(window.makeFirstResponder(field))
            window.focusWorkspace()
            window.handleWorkspaceClick(at:localPoint)
            precondition(window.firstResponder === field,"interrupted local text input")
            let previous = local.focusCount
            window.focusWorkspace(repairWebFocus:true)
            precondition(window.firstResponder === local && local.focusCount == previous + 1)
            window.focusWorkspace(repairWebFocus:true)
            precondition(local.focusCount == previous + 2,"stale web focus was skipped")
            window.handleWorkspaceClick(at:localPoint)
            precondition(local.focusCount == previous + 2,"healthy input was reset")
        }
        window.contentView!.addSubview(page)
        page.isHidden = false
        precondition(window.makeFirstResponder(browser))
        window.handleWorkspaceClick(at:localPoint)
        precondition(window.firstResponder === local,"toolbar did not regain focus")
        page.removeFromSuperview()
        precondition(!window.makeFirstResponder(browser),"detached browser took focus")
        precondition(!window.isVisible)
        window.restoreWorkspaceInput(documentLostFocus:true)
        precondition(!window.isVisible && !window.isKeyWindow,"recovery raised a closed window")
        print("PASS: authorization handoff, inactive app, 30 page switches, stale focus, normal clicks, closed window")
    }
}
