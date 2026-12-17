import WebKit

@MainActor
enum OutlookAdRules {
    static let host = "outlook.live.com"
    private static let mailbox = #"^https://outlook\.live\.com/mail/"#

    // Keep the filters in Outlook's message list and display slots. The
    // list also renders real mail, so avoid matching the visible "Ad" text.
    private static let slots = [
        #"[data-app-section="MessageList"] [data-message-ad-id]"#,
        #"""
        [data-app-section="MessageList"] div[id*="-"]:not(
            [data-convid], [role="option"], :has([data-convid], [role="option"])
        ):has(
            > div:not([class]) > div[class] :is(img[src*="/images/ads-olk-"], .fbAdLink),
            > div:not([class]) > div > div > div > div > div > div
                > div + button.ms-Button--hasMenu.ms-Button--icon
        )
        """#,
        #"[id^="owaadbar"]"#,
        #"#MainModule div[data-max-width] + div:has([id^="owaadbar"])"#,
        #"#app > .ms-Fabric > div > div > div:has(> div > div > div[id^="owaadbar"])"#,
        #"#MainModule div:has(> div > div > div > img:is([src*="adbar"], [aria-label="Set your advertising preferences"]))"#,
        #"#MainModule .LBktY > .GssDD"#,
        #"#MainModule + div:has(> div[style^="width"] > div > i[data-icon-name="OutlookLogo"])"#,
        #"[data-worknook-outlook-ad-notice]"#
    ]

    // Outlook can put an upgrade notice in the display slot after a request
    // is blocked. Identify the notice even when the slot's markup changes.
    static let noticeScript = WKUserScript(source:#"""
        (() => {
            if (location.origin !== 'https://outlook.live.com' || !location.pathname.startsWith('/mail/')) return;
            const marker = 'data-worknook-outlook-ad-notice';
            const app = '#app, #MainModule';
            const mail = '[data-app-section="MessageList"], [data-app-section="ReadingPane"],'
                + ' #ConversationReadingPaneContainer, [role="dialog"], [contenteditable]';
            const chrome = `${app}, ${mail}, [role="main"], [role="toolbar"], [role="listbox"]`;
            const upgrade = /^(?:无广告的\s*Outlook|無廣告的\s*Outlook|ad[- ]free\s+(?:Outlook|Hotmail))$/i;
            const warning = /你似乎正在使用广告阻止程序|您似乎正在使用廣告封鎖程式|it looks like you['’]re using an ad[- ]?blocker/i;
            let marked = new Set();
            let scheduled = false;

            function refresh() {
                scheduled = false;
                const notices = new Set();
                for (const link of document.querySelectorAll('#app a[href], #MainModule a[href]')) {
                    if (!upgrade.test(link.textContent.trim()) || link.closest(mail)) continue;
                    let notice;
                    for (let panel = link.parentElement; panel; panel = panel.parentElement) {
                        if (panel.matches(chrome) || panel.querySelector(chrome)) break;
                        const text = panel.textContent.replace(/\s+/g, ' ').trim();
                        if (text.length > 300) break;
                        if (warning.test(text) && panel.matches('div, aside, footer, section')) notice = panel;
                    }
                    if (notice) notices.add(notice);
                }
                for (const panel of marked) if (!notices.has(panel)) panel.removeAttribute(marker);
                for (const panel of notices) if (!marked.has(panel)) panel.setAttribute(marker, '');
                marked = notices;
            }

            new MutationObserver(() => {
                if (scheduled) return;
                scheduled = true;
                setTimeout(refresh, 0);
            }).observe(document, {subtree:true, childList:true, characterData:true});
            refresh();
        })();
        """#,injectionTime:.atDocumentStart,forMainFrameOnly:true,in:.defaultClient)

    static let compiled = Task<WKContentRuleList?,Never> {
        let adRequests = [
            #"^https?://([a-z0-9-]+\.)*adnxs\.com/"#,
            #"^https?://([a-z0-9-]+\.)*taboola\.com/"#,
            #"^https?://([a-z0-9-]+\.)*3lift\.com/"#,
            #"^https?://srtb\.msn\.com/"#,
            #"^https://outlook\.live\.com/ows/[^/]+/OutlookOptions/AdsAggregate([/?#].*)?$"#,
            #"/owa\.MailBoot~MessageAdList\.json([?#].*)?$"#
        ]
        var rules: [[String:Any]] = adRequests.map { filter in
            ["trigger":["url-filter":filter,"if-top-url":[mailbox]],"action":["type":"block"]]
        }
        rules.append([
            "trigger":["url-filter":mailbox,"if-top-url":[mailbox]],
            "action":["type":"css-display-none","selector":slots.joined(separator:",\n")]
        ])
        do {
            let json = try JSONSerialization.data(withJSONObject:rules)
            return try await WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier:"WorkNook.OutlookAds",encodedContentRuleList:String(decoding:json,as:UTF8.self))
        } catch {
            NSLog("Nook could not prepare Outlook ad filtering: %@",error.localizedDescription)
            return nil
        }
    }
}
