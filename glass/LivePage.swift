import SwiftUI
import ThinkCore
import WebKit

/// A page whose words he can quote, the way he can in a room.
final class QuotablePage: WKWebView {
  var quoting: Quoting?
  /// In a reply it shows from its top and the room does the scrolling.
  var staysPut = false {
    didSet {
      #if !os(macOS)
      scrollView.isScrollEnabled = !staysPut
      scrollView.contentInsetAdjustmentBehavior = staysPut ? .never : .automatic
      scrollView.pinchGestureRecognizer?.isEnabled = !staysPut
      #endif
    }
  }

  #if os(macOS)
  override func scrollWheel(with event: NSEvent) {
    if staysPut { nextResponder?.scrollWheel(with: event) } else { super.scrollWheel(with: event) }
  }
  #endif

  /// Until a page arrives there is only the ground behind it, never a white flash.
  func showsGround(_ shows: Bool) {
    #if os(macOS)
    setValue(shows, forKey: "drawsBackground")
    #else
    isOpaque = shows
    backgroundColor = shows ? .systemBackground : .clear
    #endif
  }

  override init(frame: CGRect, configuration: WKWebViewConfiguration) {
    configuration.userContentController.addUserScript(WKUserScript(source: Self.paper, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    super.init(frame: frame, configuration: configuration)
  }

  required init?(coder: NSCoder) { super.init(coder: coder) }

  /// A page that brings no ground of its own was written for white paper. In the dark its black
  /// words would be lost, so it gets the paper it expects.
  private static let paper = """
  (() => {
    const root = document.documentElement;
    const bare = (el) => {
      const look = el && getComputedStyle(el);
      return !look || (look.backgroundImage === 'none' && /^(transparent|rgba\\(0, 0, 0, 0\\))$/.test(look.backgroundColor));
    };
    let ours = false;
    const lay = () => {
      if (ours) root.style.background = '';
      ours = bare(root) && bare(document.body);
      if (ours) root.style.background = 'Canvas';
    };
    lay(); addEventListener('load', lay);
  })()
  """

  #if os(macOS)
  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    super.willOpenMenu(menu, with: event)
    // The page offers to copy only when words are selected.
    guard let quoting, menu.items.contains(where: { $0.identifier?.rawValue == "WKMenuItemIdentifierCopy" }) else { return }
    menu.addQuoting(quoting) { [weak self] use in
      self?.takeSelection { _, words in use(words) }
    }
  }
  #else
  override func buildMenu(with builder: any UIMenuBuilder) {
    super.buildMenu(with: builder)
    guard quoting != nil, builder.system == .context else { return }
    let quote = UIAction(title: "Quote", image: UIImage(systemName: "quote.bubble.fill")) { [weak self] _ in
      WandTaps.shared.tap()
      self?.takeSelection { $0.quote($1) }
    }
    let word = UIAction(title: "word.", image: UIImage(systemName: "wand.and.stars")) { [weak self] _ in
      WandTaps.shared.tap()
      self?.takeSelection { $0.acknowledge?($1) }
    }
    builder.insertSibling(UIMenu(options: .displayInline, children: [quote, word]), beforeMenu: .standardEdit)
  }
  #endif

  func takeSelection(_ use: @escaping @MainActor (Quoting, String) -> Void) {
    evaluateJavaScript("(() => { const s = getSelection(), t = s.toString(); s.removeAllRanges(); return t })()") { [weak self] words, _ in
      let words = (words as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard let quoting = self?.quoting, !words.isEmpty else { return }
      use(quoting, words)
    }
  }

  /// Pages on the Mac are only for his own devices, so this asks as this one.
  func open(_ url: URL, from store: ThinkAppStore) {
    Task {
      var request = URLRequest(url: url)
      if let server = store.credentialStore.loadServerURL(), let host = server.host, url.host == host,
         let token = store.credentialStore.loadDeviceToken(), !token.isEmpty {
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        // The page asks for its own pictures and styles, and only a cookie goes with those.
        var facts: [HTTPCookiePropertyKey: Any] = [.domain: host, .path: "/", .name: "think_device", .value: token]
        if server.scheme?.lowercased() == "https" { facts[.secure] = "TRUE" }
        if let cookie = HTTPCookie(properties: facts) {
          await configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
        }
      }
      load(request)
    }
  }
}

/// How a page in a reply is doing. It outlives the page itself, so its place never changes size.
@MainActor
@Observable
private final class LivePage {
  private static var known: [String: LivePage] = [:]
  private static var awake: [LivePage] = []

  static func at(_ target: String) -> LivePage {
    if let page = known[target] { return page }
    let page = LivePage()
    known[target] = page
    return page
  }

  private(set) var isAwake = false
  var height: CGFloat = 300
  var isWhole = true
  var isDrawn = false
  var trouble: String?
  var tries = 0
  @ObservationIgnored private var isNear = false

  /// Each one is a small browser, so only a few stay awake once he has scrolled past.
  func came(near: Bool) {
    isNear = near
    guard near else { return }
    isAwake = true
    Self.awake.removeAll { $0 === self }
    Self.awake.append(self)
    while Self.awake.count > 4, let far = Self.awake.firstIndex(where: { !$0.isNear }) {
      let page = Self.awake.remove(at: far)
      page.isAwake = false
      page.isDrawn = false
    }
  }

  func tryAgain() {
    trouble = nil
    isDrawn = false
    tries += 1
  }
}

/// A page an agent made for him to look at, drawn in the reply and working where it is.
struct LivePageCard: View {
  let title: String
  let target: String
  let store: ThinkAppStore

  /// Most of a screen. A longer page says so, and opens full.
  static let tallest: CGFloat = 560

  var body: some View {
    let page = LivePage.at(target)
    VStack(spacing: 0) {
      ZStack {
        ThinkTheme.surface
        if let trouble = page.trouble {
          VStack(spacing: 4) {
            Text(trouble).foregroundStyle(ThinkTheme.inkSecondary)
            Button.wand("Try again") { page.tryAgain() }.foregroundStyle(ThinkTheme.chat).fontWeight(.semibold)
          }
          .font(.system(size: 13.5))
        } else if page.isAwake, let url {
          PageInReply(url: url, page: page, store: store)
            .id(page.tries)
            .opacity(page.isDrawn ? 1 : 0)
        }
      }
      .frame(height: page.height)
      .clipped()

      Divider().overlay(ThinkTheme.border)
      Button.wand {
        if let url = URL(string: target) { store.openLink(url, caption: title) }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(title.isEmpty ? "Live page" : title)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
          if !page.isWhole { Text("See all of it").foregroundStyle(ThinkTheme.chat).fontWeight(.semibold).fixedSize() }
          Image(systemName: "arrow.up.left.and.arrow.down.right").foregroundStyle(ThinkTheme.chat)
        }
        .font(.system(size: 13))
        .foregroundStyle(ThinkTheme.inkSecondary)
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint("Opens it full")
    }
    .modifier(ReplyCard(ground: ThinkTheme.surface))
    .background(Nearness { page.came(near: $0) })
  }

  private var url: URL? {
    guard let url = URL(string: target) else { return nil }
    guard let server = store.credentialStore.loadServerURL() else { return url }
    return LocalLinkResolver.resolve(url, against: server)?.serverURL ?? URL(string: target, relativeTo: server)?.absoluteURL
  }
}

/// The page keeps one height of its own, and shows as much of it as it fills. If the page itself
/// grew and shrank with its content, one sized to the screen would never settle.
@MainActor
private struct PageInReply {
  let url: URL
  let page: LivePage
  let store: ThinkAppStore

  func makeCoordinator() -> Coordinator { Coordinator(page: page, store: store) }

  private func open(_ coordinator: Coordinator) -> NativeView {
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    setup.userContentController.add(coordinator, name: "size")
    setup.userContentController.addUserScript(WKUserScript(source: Self.measure, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    #if !os(macOS)
    setup.allowsInlineMediaPlayback = true
    #endif
    let web = QuotablePage(frame: CGRect(x: 0, y: 0, width: 320, height: LivePageCard.tallest), configuration: setup)
    web.navigationDelegate = coordinator
    web.showsGround(false)
    // A drag that isn't for something on the page moves the room.
    web.staysPut = true
    web.quoting = store.quoting(page: { [weak web] in web?.title }, target: url.path)

    let frame = NativeView()
    #if os(macOS)
    frame.wantsLayer = true
    let layer = frame.layer
    layer?.maskedCorners = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    #else
    let layer: CALayer? = frame.layer
    layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    #endif
    layer?.masksToBounds = true
    layer?.cornerRadius = 11
    layer?.cornerCurve = .continuous
    frame.addSubview(web)
    web.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      web.topAnchor.constraint(equalTo: frame.topAnchor),
      web.leadingAnchor.constraint(equalTo: frame.leadingAnchor),
      web.trailingAnchor.constraint(equalTo: frame.trailingAnchor),
      web.heightAnchor.constraint(equalToConstant: LivePageCard.tallest),
    ])
    web.open(url, from: store)
    return frame
  }

  private static func close(_ view: NativeView) {
    guard let web = view.subviews.first as? WKWebView else { return }
    web.stopLoading()
    web.configuration.userContentController.removeAllScriptMessageHandlers()
  }

  private static let measure = """
  (() => {
    if (!document.querySelector('meta[name=viewport]')) {
      const m = document.createElement('meta'); m.name = 'viewport'; m.content = 'width=device-width, initial-scale=1';
      (document.head || document.documentElement).append(m);
    }
    let last = 0;
    const tell = () => {
      const body = document.body; if (!body) return;
      let end = 0;
      for (const el of body.children) {
        const box = el.getBoundingClientRect(), look = getComputedStyle(el);
        if (box.height && look.position !== 'fixed') end = Math.max(end, box.bottom + scrollY + (parseFloat(look.marginBottom) || 0));
      }
      end = Math.ceil(end + (parseFloat(getComputedStyle(body).paddingBottom) || 0) + (parseFloat(getComputedStyle(body).marginBottom) || 0));
      if (!end) end = document.documentElement.scrollHeight;
      if (end !== last) webkit.messageHandlers.size.postMessage(last = end);
    };
    const watch = new ResizeObserver(tell);
    watch.observe(document.documentElement); if (document.body) watch.observe(document.body);
    addEventListener('load', tell); tell();
  })()
  """

  final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    let page: LivePage
    let store: ThinkAppStore

    init(page: LivePage, store: ThinkAppStore) {
      self.page = page
      self.store = store
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard let height = message.body as? Double, height > 0 else { return }
      page.height = min(max(height, 44), LivePageCard.tallest)
      page.isWhole = height <= LivePageCard.tallest + 1
      page.isDrawn = true
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
      guard action.navigationType == .linkActivated, let url = action.request.url else { return .allow }
      // A place on the same page stays on it.
      if url.fragment != nil, url.path == webView.url?.path, url.host == webView.url?.host { return .allow }
      store.openLink(url)
      return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
      guard let trouble = response.trouble else { return .allow }
      page.trouble = trouble
      return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { page.isDrawn = true }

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
extension PageInReply: NSViewRepresentable {
  func makeNSView(context: Context) -> NSView { open(context.coordinator) }
  func updateNSView(_ view: NSView, context: Context) {}
  static func dismantleNSView(_ view: NSView, coordinator: Coordinator) { close(view) }
}
#else
extension PageInReply: UIViewRepresentable {
  func makeUIView(context: Context) -> UIView { open(context.coordinator) }
  func updateUIView(_ view: UIView, context: Context) {}
  static func dismantleUIView(_ view: UIView, coordinator: Coordinator) { close(view) }
}
#endif

extension WKNavigationResponse {
  /// The Mac explains itself on a page of its own. Anything else it says with an error is for a machine.
  var trouble: String? {
    guard isForMainFrame else { return nil }
    if let answer = response as? HTTPURLResponse, answer.statusCode >= 400, answer.mimeType != "text/html" {
      return answer.statusCode == 404 ? "This is no longer on your Mac." : "Your Mac couldn’t open this."
    }
    return canShowMIMEType ? nil : Fit.device + " can’t show this kind of file."
  }
}

extension Error {
  /// Nil when the page was only left for another one.
  var pageTrouble: String? {
    let error = self as NSError
    if error.code == NSURLErrorCancelled || (error.domain == "WebKitErrorDomain" && error.code == 102) { return nil }
    return "This page didn’t open. Your Mac may be busy or asleep."
  }
}
