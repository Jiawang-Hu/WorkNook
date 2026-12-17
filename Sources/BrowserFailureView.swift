import AppKit

final class BrowserFailureView:NSView {
    private let title:NSTextField
    private let status = NSTextField(labelWithString:"")
    private let retry:()->Void
    private let destination:URL
    private var leftAbove:TimeInterval?
    var onReturnFromAbove:(()->Void)?

    init(bounds:NSRect,message:String,url:URL,retry:@escaping()->Void) {
        self.retry = retry
        destination = url
        title = NSTextField(labelWithString:message)
        let stack = NSStackView()
        super.init(frame:bounds)
        autoresizingMask = [.width,.height]
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo:centerXAnchor),
            stack.centerYAnchor.constraint(equalTo:centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo:widthAnchor,constant:-32)
        ])
        let icon = NSImageView(image:NSImage(systemSymbolName:"exclamationmark.circle",accessibilityDescription:nil)!)
        icon.symbolConfiguration = .init(pointSize:28,weight:.regular)
        icon.contentTintColor = .secondaryLabelColor
        stack.addArrangedSubview(icon)
        title.font = .systemFont(ofSize:17,weight:.semibold)
        title.textColor = .labelColor
        stack.addArrangedSubview(title)
        let host = NSTextField(labelWithString:url.host ?? "")
        host.lineBreakMode = .byTruncatingHead
        host.textColor = .secondaryLabelColor
        stack.addArrangedSubview(host)
        host.widthAnchor.constraint(lessThanOrEqualTo:stack.widthAnchor).isActive = true
        status.font = .systemFont(ofSize:12)
        status.textColor = .secondaryLabelColor
        status.isHidden = true
        stack.addArrangedSubview(status)
        let retryButton = NSButton(title:"重试",target:self,action:#selector(tryAgain))
        retryButton.bezelColor = .controlAccentColor
        let external = NSButton(title:"在外部浏览器打开",target:self,action:#selector(openExternal))
        let actions = NSStackView(views:[retryButton,external])
        actions.spacing = 8
        stack.setCustomSpacing(20,after:host)
        stack.addArrangedSubview(actions)
    }

    required init?(coder:NSCoder) { fatalError() }

    // A menu bar utility can switch nodes while WorkNook stays key. Only
    // observe entry/exit on this failure screen, never global mouse events.
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, onReturnFromAbove != nil else { return }
        if trackingAreas.isEmpty {
            addTrackingArea(NSTrackingArea(rect:.zero,options:[.inVisibleRect,.activeInKeyWindow,.mouseEnteredAndExited],
                                          owner:self,userInfo:nil))
        }
        noteExit(window.mouseLocationOutsideOfEventStream)
    }

    private func noteExit(_ point:NSPoint) {
        leftAbove = convert(point,from:nil).y >= bounds.maxY - 2 ? ProcessInfo.processInfo.systemUptime : nil
    }

    override func mouseExited(with event:NSEvent) { noteExit(event.locationInWindow) }
    override func mouseEntered(with event:NSEvent) {
        defer { leftAbove = nil }
        guard let leftAbove, ProcessInfo.processInfo.systemUptime - leftAbove >= 1 else { return }
        onReturnFromAbove?()
    }

    func showStatus(_ message:String) {
        status.stringValue = message
        status.isHidden = message.isEmpty
    }

    @objc private func tryAgain() { retry() }
    @objc private func openExternal() {
        guard NSWorkspace.shared.open(destination) else {
            title.stringValue = "无法在外部浏览器打开"
            return
        }
    }
}
