import SwiftUI
import ThinkCore
import WebKit

/// Something on the Mac he has opened over the room.
struct ActiveLocalPreview: Identifiable, Equatable {
  let id = UUID()
  let resolved: LocalLinkResolver.ResolvedLocalLink
  /// What the reply called it, for a page that doesn't name itself.
  var caption = ""

  var name: String { caption.isEmpty ? resolved.name : caption }
}

/// How a page he opened is doing.
@MainActor
@Observable
final class OpenPage {
  var title = ""
  var trouble: String?
  var hasArrived = false
  var canGoBack = false
  var tries = 0
  @ObservationIgnored weak var web: WKWebView?

  func goBack() { web?.goBack() }

  func tryAgain() {
    trouble = nil
    hasArrived = false
    tries += 1
  }
}

@MainActor
struct PageView {
  let url: URL
  let caption: String
  let page: OpenPage
  let store: ThinkAppStore
  let leave: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(page: page, store: store, leave: leave) }

  fileprivate func open(_ coordinator: Coordinator) -> QuotablePage {
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    #if !os(macOS)
    setup.allowsInlineMediaPlayback = true
    #endif
    let web = QuotablePage(frame: .zero, configuration: setup)
    web.navigationDelegate = coordinator
    web.allowsBackForwardNavigationGestures = true
    web.showsGround(false)
    let (page, caption) = (page, caption)
    web.quoting = store.quoting(page: { page.title.isEmpty ? caption : page.title }, target: url.path)
    page.web = web
    web.open(url, from: store)
    return web
  }

  final class Coordinator: NSObject, WKNavigationDelegate {
    let page: OpenPage
    let store: ThinkAppStore
    let leave: () -> Void

    init(page: OpenPage, store: ThinkAppStore, leave: @escaping () -> Void) {
      self.page = page
      self.store = store
      self.leave = leave
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
      guard action.navigationType == .linkActivated, let url = action.request.url else { return .allow }
      if url.host == webView.url?.host {
        // One page on the Mac leads to the next in the same sheet.
        if url.path == webView.url?.path { return .allow }
        if let server = store.credentialStore.loadServerURL() {
          if LocalLinkResolver.room(url, against: server) != nil {
            leave()
          } else if LocalLinkResolver.resolve(url, against: server)?.isWebPreview == true {
            return .allow
          }
        }
      }
      store.openLink(url)
      return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
      guard let trouble = response.trouble else { return .allow }
      page.trouble = trouble
      return .cancel
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
      page.hasArrived = true
      page.canGoBack = webView.canGoBack
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      if let url = webView.url { Attention.shared.open(url, loaded: true) }
      page.canGoBack = webView.canGoBack
      // A document the Mac laid out is titled with its file. Its first heading says what it is.
      let file = webView.url?.lastPathComponent ?? ""
      webView.evaluateJavaScript("[document.title, (document.querySelector('h1') || {}).textContent || '']") { [page] words, _ in
        let words = (words as? [String] ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        page.title = words.first { !$0.isEmpty && $0 != file } ?? (page.canGoBack ? file : "")
      }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { fail(error) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { fail(error) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    private func fail(_ error: any Error) {
      guard page.trouble == nil, let words = error.pageTrouble else { return }
      page.trouble = words
    }
  }
}

#if os(macOS)
extension PageView: NSViewRepresentable {
  func makeNSView(context: Context) -> QuotablePage { open(context.coordinator) }
  func updateNSView(_ view: QuotablePage, context: Context) {}
}
#else
extension PageView: UIViewRepresentable {
  func makeUIView(context: Context) -> QuotablePage { open(context.coordinator) }
  func updateUIView(_ view: QuotablePage, context: Context) {}
}
#endif
