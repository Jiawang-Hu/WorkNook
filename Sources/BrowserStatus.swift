import AppKit

// This layer belongs to the tab, above its native web surface.
final class BrowserStatus:NSView {
    private let title = NSTextField(labelWithString:"正在打开站点…")
    private let stack = NSStackView()
    private let spinner = NSProgressIndicator()
    private var retry:(()->Void)?
    private var destination:URL?

    init(bounds:NSRect) {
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
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.sizeToFit()
        stack.addArrangedSubview(spinner)
        title.font = .systemFont(ofSize:14,weight:.medium)
        title.textColor = .secondaryLabelColor
        stack.addArrangedSubview(title)
    }
    required init?(coder:NSCoder) { fatalError() }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil && destination == nil { spinner.startAnimation(nil) }
        else { spinner.stopAnimation(nil) }
    }

    func showFailure(_ message:String, url:URL, retry:@escaping()->Void) {
        self.retry = retry
        destination = url
        spinner.removeFromSuperview()
        let icon = NSImageView(image:NSImage(systemSymbolName:"exclamationmark.circle",accessibilityDescription:nil)!)
        icon.symbolConfiguration = .init(pointSize:28,weight:.regular)
        icon.contentTintColor = .secondaryLabelColor
        stack.insertArrangedSubview(icon,at:0)
        title.stringValue = message
        title.font = .systemFont(ofSize:17,weight:.semibold)
        title.textColor = .labelColor
        let host = NSTextField(labelWithString:url.host ?? "")
        host.lineBreakMode = .byTruncatingHead
        host.textColor = .secondaryLabelColor
        stack.addArrangedSubview(host)
        host.widthAnchor.constraint(lessThanOrEqualTo:stack.widthAnchor).isActive = true
        let retryButton = NSButton(title:"重试",target:self,action:#selector(tryAgain))
        retryButton.bezelColor = .controlAccentColor
        let external = NSButton(title:"在外部浏览器打开",target:self,action:#selector(openExternal))
        let actions = NSStackView(views:[retryButton,external])
        actions.spacing = 8
        stack.setCustomSpacing(20,after:host)
        stack.addArrangedSubview(actions)
    }

    @objc private func tryAgain() { retry?() }
    @objc private func openExternal() {
        guard let destination, NSWorkspace.shared.open(destination) else {
            title.stringValue = "无法在外部浏览器打开"
            return
        }
    }
}
