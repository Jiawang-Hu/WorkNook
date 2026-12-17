import WebKit

// swiftc Sources/OutlookAdRules.swift Tests/OutlookAdRulesTest.swift -o .build/outlook-ads-test
// Simulated documents exercise the real WebKit rules without a mailbox session.
@main
@MainActor
final class OutlookAdRulesTest:NSObject, WKNavigationDelegate {
    private var finished:CheckedContinuation<Void,Error>?

    static func main() async throws {
        try await OutlookAdRulesTest().checkVisibility()
    }

    private func checkVisibility() async throws {
        guard let rules = await OutlookAdRules.compiled.value else { preconditionFailure("Outlook rules did not compile") }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(rules)
        config.userContentController.addUserScript(OutlookAdRules.noticeScript)
        let view = WKWebView(frame:CGRect(x:0,y:0,width:800,height:600),configuration:config)
        view.navigationDelegate = self

        let warning = """
        <span>你似乎正在使用广告阻止程序。若要最大化收件箱中的空间，请注册 <a href="/fixture">无广告的 Outlook</a>。</span>
        """
        let html = """
        <!doctype html><div id="app"><div id="MainModule">
          <div data-app-section="MessageList">
            <div id="ad-row" data-message-ad-id="fixture">广告</div>
            <div id="ad-card"><div><div class="container"><div class="fbAdLink">广告</div></div></div></div>
            <div id="mail-row" role="option" data-convid="message">广告投放报告</div>
          </div>
          <div id="reading-pane" data-max-width="2400">
            <div id="ConversationReadingPaneContainer"><p id="mail-body">\(warning)</p></div>
          </div>
          <div id="banner"><div id="owaadbar-fixture">广告</div></div>
        </div><footer id="notice"></footer></div>
        """
        for (address,filtered) in [
            ("https://outlook.live.com/mail/0/inbox",true),
            ("https://login.live.com/mail/",false),
            ("https://outlook.live.com/owa/",false)
        ] {
            try await withCheckedThrowingContinuation { continuation in
                finished = continuation
                view.loadSimulatedRequest(URLRequest(url:URL(string:address)!),responseHTML:html)
            }
            let visible = try await view.callAsyncJavaScript("""
                const footer = document.getElementById('notice');
                footer.innerHTML = '<div>广告<div>' + warning + '</div></div>';
                const visible = () => [...document.querySelectorAll('#ad-row,#ad-card,#mail-row,#mail-body,#banner,#notice')]
                    .filter(node => node.getClientRects().length).map(node => node.id);
                await new Promise(resolve => setTimeout(resolve, 50));
                const withNotice = visible();
                footer.textContent = 'Mailbox status';
                await new Promise(resolve => setTimeout(resolve, 50));
                return [withNotice, visible()];
                """,arguments:["warning":warning],in:nil,contentWorld:.page) as? [[String]]
            let all = ["ad-row","ad-card","mail-row","mail-body","banner","notice"]
            let expected = filtered ? [["mail-row","mail-body"],["mail-row","mail-body","notice"]] : [all,all]
            precondition(visible == expected,"Unexpected visible elements on \(address): \(visible ?? [])")
        }
        print("Outlook ads and the replacement notice are hidden while messages and other pages stay visible")
    }

    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {
        finished?.resume()
        finished = nil
    }

    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        finished?.resume(throwing:error)
        finished = nil
    }
}
