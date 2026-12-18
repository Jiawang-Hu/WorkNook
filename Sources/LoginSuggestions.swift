import AppKit

// A sibling of the browser, outside the page and the keyboard focus chain.
@MainActor
final class LoginSuggestions: NSView {
    override var acceptsFirstResponder:Bool { false }
    override var isFlipped:Bool { true }
    var choose:((String)->Void)?
    private var rows:[(rect:NSRect,action:String)] = []
    private var highlighted:Int? { didSet { needsDisplay = true } }
    private var tracking:NSTrackingArea?
    var firstAction:String? { rows.first?.action }

    init(user:String, hasPassword:Bool, passwordField:Bool, review:String? = nil, conflict:Bool = false) {
        let available = review == nil && !conflict && !user.isEmpty && (!passwordField || hasPassword)
        let width:CGFloat = 308
        super.init(frame:NSRect(x:0,y:0,width:width,height:available ? 110:66))
        wantsLayer = true
        appearance = NSAppearance(named:.aqua)
        layer?.cornerRadius = 16
        layer?.backgroundColor = NSColor(srgbRed:0.98,green:0.985,blue:1,alpha:1).cgColor
        layer?.borderWidth = 0.6
        layer?.borderColor = NSColor(srgbRed:0.81,green:0.85,blue:0.96,alpha:1).cgColor
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 18
        shadow.shadowOffset = NSSize(width:0,height:-3)
        shadow.shadowColor = NSColor(srgbRed:0.13,green:0.22,blue:0.52,alpha:0.2)
        self.shadow = shadow
        func label(_ text:String,_ y:CGFloat,_ size:CGFloat,_ secondary:Bool = false) {
            let field = NSTextField(labelWithString:text)
            field.font = .systemFont(ofSize:size,weight:secondary ? .regular : .medium)
            field.textColor = secondary ? .darkGray : .black
            field.lineBreakMode = .byTruncatingMiddle
            field.frame = NSRect(x:46,y:y,width:width-60,height:20)
            addSubview(field)
        }
        func symbol(_ image:String,_ y:CGFloat) {
            let icon = NSImageView(frame:NSRect(x:15,y:y,width:20,height:20))
            icon.image = NSImage(systemSymbolName:image,accessibilityDescription:nil)
            icon.contentTintColor = NSColor(srgbRed:0.24,green:0.27,blue:0.9,alpha:1)
            addSubview(icon)
        }
        if let review {
            symbol("shield.lefthalf.filled",23)
            label("核对登录网站…",14,14)
            label(review,35,12,true)
            rows.append((NSRect(x:5,y:5,width:width-10,height:56),"reviewLogin"))
            return
        }
        if conflict {
            symbol("exclamationmark.shield",23)
            label("核对密码框…",14,14)
            label("网页将此框标记为新密码",35,12,true)
            rows.append((NSRect(x:5,y:5,width:width-10,height:56),"reviewPassword"))
            return
        }
        symbol("key.fill",23)
        rows.append((NSRect(x:5,y:5,width:width-10,height:56),available ? "fillLogin":"prepareLogin"))
        label(available ? user : "添加账号和密码",14,14)
        label(available ? (hasPassword ? "账号和密码 · WorkNook":"邮箱账号 · WorkNook") : "在本机加密保存并填入登录页",35,12,true)
        if available {
            let separator = NSBox(frame:NSRect(x:1,y:65,width:width-2,height:1))
            separator.boxType = .separator
            addSubview(separator)
            rows.append((NSRect(x:5,y:69,width:width-10,height:36),"edit"))
            symbol("person.crop.circle",77)
            label("管理账号和密码",78,13)
        }
    }
    required init?(coder:NSCoder) { fatalError() }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect:bounds,options:[.mouseMoved,.mouseEnteredAndExited,.activeInKeyWindow],owner:self)
        tracking = area
        addTrackingArea(area)
    }
    override func hitTest(_ point:NSPoint)->NSView? { frame.contains(point) ? self:nil }
    override func draw(_ dirtyRect:NSRect) {
        if let highlighted {
            NSColor(red:0.93,green:0.94,blue:1,alpha:1).setFill()
            NSBezierPath(roundedRect:rows[highlighted].rect,xRadius:11,yRadius:11).fill()
        }
    }
    private func index(_ event:NSEvent)->Int? {
        let p = convert(event.locationInWindow,from:nil)
        return rows.firstIndex { $0.rect.contains(p) }
    }
    override func mouseMoved(with event:NSEvent) { highlighted = index(event) }
    override func mouseExited(with event:NSEvent) { highlighted = nil }
    override func mouseDown(with event:NSEvent) { highlighted = index(event) }
    override func mouseUp(with event:NSEvent) {
        if let i = index(event), i == highlighted { choose?(rows[i].action) }
    }
    private var keyboardIndex:Int?
    func handleKey(_ code:UInt16)->Bool {
        switch code {
        case 125: keyboardIndex = min((keyboardIndex ?? -1)+1,rows.count-1)
        case 126: keyboardIndex = max((keyboardIndex ?? rows.count)-1,0)
        case 36:
            guard let keyboardIndex else { return false }
            choose?(rows[keyboardIndex].action)
            return true
        default: return false
        }
        highlighted = keyboardIndex
        return true
    }
}

extension App {
    func dismissSuggestions() {
        suggestionGeneration &+= 1
        waitingForField = false
        suggestions?.removeFromSuperview()
        suggestions = nil
    }
    // Hydration and entrance animations can finish after focus. Limit retries
    // to this focus event. Typing, scrolling, Esc and navigation invalidate it.
    func loginFocused(_ box:BrowserPage) {
        guard current === box else { return }
        dismissSuggestions()
        guard box.view.canShow else { return }
        waitingForField = true
        let generation = suggestionGeneration
        for delay in [0.03, 0.20, 0.65, 1.5] {
            DispatchQueue.main.asyncAfter(deadline:.now()+delay) { [weak self, weak box] in
                guard let self, let box, self.current === box, self.suggestions == nil,
                      self.suggestionGeneration == generation, box.view.canShow else { return }
                self.inspectField(automatic:true)
            }
        }
    }
    private func reviewLogin(_ box:BrowserPage, target:LoginTarget, url:URL) {
        guard box.kind == .account, box.loginTarget == target, current === box,
              window.attachedSheet == nil, let saved = LoginDestination.accountOrigin(home:box.home,page:box.home) else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "允许此标签页在其他网站显示填充建议？"
        let parent = target.frame == nil ? "" : "当前网页  " + target.page + "\n"
        alert.informativeText = "保存的网站  " + saved + "\n" + parent + "接收账号和密码的网站  " + target.recipient +
            "\n\n请确认接收网站是该账号的官方登录入口。若使用另一网站的账号登录，请取消。允许后仍需选择账号才会填入，关闭标签页后授权失效。"
        alert.addButton(withTitle:"取消")
        alert.addButton(withTitle:"允许此标签页")
        alert.beginSheetModal(for:window) { [weak self, weak box] answer in
            guard answer == .alertSecondButtonReturn, let self, let box, self.current === box,
                  box.view.canShow, box.view.address == url, box.loginTarget == target else { return }
            box.approveLogin(target)
            box.view.focusPage()
            self.loginFocused(box)
        }
    }
    func fillLogin(_ box:BrowserPage, target:LoginTarget, user:String, password:String,
                   confirmedLogin:Bool = false, reply:@escaping(Int?)->Void) {
        guard current === box, let url = box.view.address else { reply(nil); return }
        let reviewID = UUID().uuidString
        box.view.fill(user:user,password:password,origins:target.origins,confirmedLogin:confirmedLogin,reviewID:reviewID) { [weak self, weak box] mask in
            guard mask == -1 else { reply(mask); return }
            guard let self, let box, self.current === box, box.view.canShow, box.view.address == url,
                  box.loginTarget == target, box.loginOrigin == target.recipient,
                  self.window.attachedSheet == nil else { reply(nil); return }
            self.dismissSuggestions()
            let alert = NSAlert()
            alert.messageText = "此密码属于另一个账号，仍要填入吗？"
            alert.addButton(withTitle:"取消")
            alert.addButton(withTitle:"填入密码")
            alert.beginSheetModal(for:self.window) { [weak self, weak box] answer in
                guard let self, let box, self.current === box, box.view.canShow, box.view.address == url,
                      box.loginTarget == target, box.loginOrigin == target.recipient else { reply(nil); return }
                box.view.focusPage()
                guard answer == .alertSecondButtonReturn else { reply(nil); return }
                box.view.fill(user:user,password:password,origins:target.origins,confirmedLogin:confirmedLogin,
                              reviewID:reviewID,confirmedMismatch:true) { reply($0) }
            }
        }
    }
    // Keep the override out of the JS workspace bridge. It is good for one
    // selection only, on this exact page with the conflicting markup still present.
    private func reviewPassword(_ box:BrowserPage, id:String, user:String, target:LoginTarget, url:URL) {
        guard box.kind == .account, box.loginOrigin == target.recipient, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "确认正在登录已有账号？"
        alert.informativeText = "网站  " + target.recipient + "\n账号  " + user +
            "\n\n页面显示为登录，但网页把密码框标成了新密码。仅在确定正在登录此账号时填入。注册、修改或重置密码时请取消。"
        alert.addButton(withTitle:"取消")
        alert.addButton(withTitle:"仅填入这一次")
        alert.beginSheetModal(for:window) { [weak self, weak box] answer in
            guard answer == .alertSecondButtonReturn, let self, let box, self.current === box,
                  box.view.canShow, box.view.address == url, box.loginTarget == target,
                  box.loginOrigin == target.recipient, let record = try? self.vault.accountCredentials(id:id,home:box.home),
                  record.0 == user, !record.1.isEmpty else { return }
            box.view.focusPage()
            self.fillLogin(box,target:target,user:user,password:record.1,confirmedLogin:true) { [weak self, weak box] mask in
                guard let self, let box, self.current === box, let mask, mask & 2 == 0 else { return }
                self.send("loginFieldChanged")
            }
        }
    }
    func inspectField(click:NSPoint? = nil, automatic:Bool = false) {
        if !automatic { dismissSuggestions() }
        guard window.attachedSheet == nil, let box = current, let url = box.view.address,
              let target = box.loginTarget else { return }
        #if !TESTING
        guard window.isKeyWindow else { return }
        #endif
        waitingForField = true
        let origin = target.recipient
        let needsReview = box.loginOrigin == nil
        let generation = suggestionGeneration
        box.view.inspectLogin(target.origins) { [weak self,weak box] kind,rect,mailUser in
            guard let self, let box, (1...3).contains(kind), self.current === box,
                  generation == self.suggestionGeneration, url == box.view.address else { return }
            var field = rect
            let bounds = box.view.bounds
            if field == .zero, let click {
                field = NSRect(x:click.x-24,y:bounds.height-click.y-25,width:120,height:50)
            }
            guard [field.minX,field.minY,field.width,field.height].allSatisfy({$0.isFinite}),
                  field.intersects(bounds), field.width > 0, field.height > 0 else { return }
            if let click, !field.insetBy(dx:-3,dy:-3).contains(NSPoint(x:click.x,y:bounds.height-click.y)) { return }
            self.ui.callAsyncJavaScript("return loginSummary()",arguments:[:],in:nil,in:.page) { [weak self,weak box] result in
                guard let self, let box, self.current === box, generation == self.suggestionGeneration,
                      url == box.view.address, case .success(let raw) = result,
                      self.suggestions == nil, box.view.canShow, box.loginTarget == target,
                      let data = raw as? [String:Any], let id = data["id"] as? String,
                      UUID(uuidString:id) == box.id, let user = data["user"] as? String else { return }
                let saved = data["saved"] as? Bool == true
                guard kind != 3 || (box.kind == .account && saved) else { return }
                // Leave the site's password field alone unless we can offer a saved login.
                if box.kind == .mail, kind == 2 {
                    guard saved, !user.isEmpty else { return }
                    if box.mailSignIn != nil, let mailUser, mailUser.lowercased() != user.lowercased() { return }
                }
                let popup = LoginSuggestions(user:user,hasPassword:saved,passwordField:kind == 2,
                                             review:needsReview ? origin : nil,conflict:kind == 3)
                let x = min(max(field.minX,8),bounds.width-popup.frame.width-8)
                let below = bounds.height-field.maxY-popup.frame.height-6
                let y = below >= 5 ? below : bounds.height-field.minY+6
                guard y+popup.frame.height <= bounds.height else { return }
                popup.setFrameOrigin(box.view.convert(NSPoint(x:x,y:y),to:self.window.contentView))
                popup.choose = { [weak self,weak box] action in
                    guard let self, let box, self.current === box, url == box.view.address,
                          generation == self.suggestionGeneration, box.loginTarget == target else { return }
                    self.dismissSuggestions()
                    if action == "reviewLogin" {
                        self.reviewLogin(box,target:target,url:url)
                        return
                    }
                    guard box.loginOrigin == origin else { return }
                    if action == "reviewPassword" {
                        self.reviewPassword(box,id:id,user:user,target:target,url:url)
                        return
                    }
                    self.send("chooseLogin",["id":id,"tab":box.tab,"origin":origin,"action":action])
                }
                self.waitingForField = false
                self.suggestions = popup
                self.window.contentView?.addSubview(popup,positioned:.above,relativeTo:nil)
            }
        }
    }
}
