import AppKit
import SwiftUI
import ThinkCore

/// The room's words, in a column wide enough to read.
struct MacTranscript: View {
  let store: ThinkAppStore
  let scroll: TranscriptScroll

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        Group {
          if !store.messages.isEmpty {
            VStack(alignment: .leading, spacing: 18) {
              ForEach(store.messages) { message in
                MessageRowView(store: store, message: message)
                  .background { if message.id == store.roomPlace.answer { AnswerTop(scroll: scroll) } }
                  .id(message.id)
              }
              Color.clear.frame(height: 8)
            }
            .frame(maxWidth: 820)
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 14)
            .frame(maxWidth: .infinity)
            .environment(\.holdStill, HoldStill(place: scroll) { scroll.letGo() })
          } else if store.currentSession != nil {
            WaitingRoom(store: store).padding(.top, 72)
          } else {
            NewRoom(store: store).padding(.top, 72).padding(.horizontal, 28)
          }
        }
        .background(ScrollFinder(scroll: scroll))
      }
      .onChange(of: store.roomPlace) { scroll.go(to: store.roomPlace) }
      .onChange(of: store.scrollToMessageID) { _, id in
        guard let id else { return }
        scroll.letGo()
        withAnimation(.easeInOut(duration: 0.25)) { proxy.scrollTo(id, anchor: .center) }
        store.scrollToMessageID = nil
      }
    }
  }
}

/// Follows the newest words while he is at the end, and stays put anywhere else. A room opens at the
/// first words of an answer longer than the window, and stays there until he moves.
@MainActor
@Observable
final class TranscriptScroll {
  private(set) var isAwayFromEnd = false

  @ObservationIgnored private weak var view: NSScrollView?
  @ObservationIgnored private weak var answer: NSView?
  @ObservationIgnored private var isAtEnd = true
  @ObservationIgnored private var isLanding = false
  @ObservationIgnored private var isMine = false
  /// A room that has just opened goes on growing for a moment, as its rows find their size.
  @ObservationIgnored private var settles = Date.distantPast
  @ObservationIgnored private var seen = CGSize.zero
  @ObservationIgnored private var height: CGFloat = 0

  func go(to place: RoomPlace) {
    if place.ifAtEnd, !isAtEnd { return }
    isAtEnd = true
    isLanding = place.answer != nil
    settles = Date().addingTimeInterval(0.85)
    DispatchQueue.main.async { self.rest() }
  }

  func goToEnd() {
    isAtEnd = true
    isLanding = false
    rest(animated: true)
  }

  /// He has taken hold of it, or something he opened is about to change its height.
  func letGo() {
    isAtEnd = false
    isLanding = false
    settles = .distantPast
  }

  fileprivate func found(answer: NSView) {
    self.answer = answer
    guard isLanding else { return }
    settles = Date().addingTimeInterval(0.85)
    DispatchQueue.main.async { self.rest() }
  }

  fileprivate func attach(to next: NSScrollView) {
    guard next !== view else { return }
    view = next
    let clip = next.contentView
    clip.postsBoundsChangedNotifications = true
    clip.postsFrameChangedNotifications = true
    next.documentView?.postsFrameChangedNotifications = true
    let center = NotificationCenter.default
    center.removeObserver(self)
    center.addObserver(self, selector: #selector(hisScroll), name: NSScrollView.didLiveScrollNotification, object: next)
    center.addObserver(self, selector: #selector(moved), name: NSView.boundsDidChangeNotification, object: clip)
    center.addObserver(self, selector: #selector(grew), name: NSView.frameDidChangeNotification, object: clip)
    center.addObserver(self, selector: #selector(grew), name: NSView.frameDidChangeNotification, object: next.documentView)
    measure()
    rest()
  }

  private var end: CGFloat {
    guard let view, let all = view.documentView else { return 0 }
    return max(-view.contentInsets.top, all.frame.height + view.contentInsets.bottom - view.contentView.bounds.height)
  }

  private var fromEnd: CGFloat { end - (view?.contentView.bounds.minY ?? 0) }

  private func measure() {
    seen = view?.contentView.bounds.size ?? .zero
    height = view?.documentView?.frame.height ?? 0
  }

  /// The end, or the first words of an answer longer than the window.
  private func rest(animated: Bool = false) {
    defer { look() }
    guard let view, isAtEnd || isLanding else { return }
    var place = end
    if isLanding, let answer, let all = view.documentView, answer.isDescendant(of: all) {
      let top = answer.convert(answer.bounds, to: all).minY - view.contentInsets.top - 14
      isAtEnd = top >= end
      place = min(top, end)
    }
    let clip = view.contentView
    guard abs(clip.bounds.minY - place) > 0.5 else { return }
    let point = CGPoint(x: clip.bounds.minX, y: place)
    isMine = true
    if animated {
      NSAnimationContext.runAnimationGroup { step in
        step.duration = 0.28
        step.timingFunction = CAMediaTimingFunction(name: .easeOut)
        clip.animator().setBoundsOrigin(point)
      } completionHandler: { [weak self] in
        MainActor.assumeIsolated {
          self?.isMine = false
          self?.rest()
        }
      }
    } else {
      clip.scroll(to: point)
      isMine = false
    }
    view.reflectScrolledClipView(clip)
  }

  private func look() {
    let next = !isAtEnd && fromEnd > 64 && end > 80
    if next != isAwayFromEnd { isAwayFromEnd = next }
  }

  @objc private func hisScroll() {
    settles = .distantPast
    isLanding = false
    if fromEnd > 48 { isAtEnd = false } else if fromEnd <= 28 { isAtEnd = true }
    look()
  }

  @objc private func moved() {
    guard !isMine, let view else { return }
    if abs(view.contentView.bounds.height - seen.height) > 0.5 { return grew() }
    // The keys, or going to a message he chose.
    if Date() > settles, abs((view.documentView?.frame.height ?? 0) - height) < 0.5 { hisScroll() }
  }

  @objc private func grew() {
    let before = height
    measure()
    // Something he opened is closed again and the end is in view, so follow the words as before.
    if !isAtEnd, !isLanding, height < before - 0.5, fromEnd <= 28 { isAtEnd = true }
    if isLanding, isAtEnd, Date() > settles { isLanding = false }
    rest()
    // The rows take their new places just after the room takes its new height.
    if isLanding { DispatchQueue.main.async { self.rest() } }
  }
}

/// Finds the scroll view the room is in.
private struct ScrollFinder: NSViewRepresentable {
  let scroll: TranscriptScroll

  func makeNSView(context: Context) -> Finder { Finder(scroll) }
  func updateNSView(_ view: Finder, context: Context) { view.look() }

  final class Finder: NSView {
    private let scroll: TranscriptScroll

    init(_ scroll: TranscriptScroll) {
      self.scroll = scroll
      super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func look() { if let view = enclosingScrollView { scroll.attach(to: view) } }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      look()
    }
  }
}

/// Marks where an answer begins, for a room that opens there.
private struct AnswerTop: NSViewRepresentable {
  let scroll: TranscriptScroll

  func makeNSView(context: Context) -> Mark { Mark(scroll) }
  func updateNSView(_ view: Mark, context: Context) {}

  final class Mark: NSView {
    private weak var scroll: TranscriptScroll?

    init(_ scroll: TranscriptScroll) {
      self.scroll = scroll
      super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if window != nil { scroll?.found(answer: self) }
    }
  }
}

/// A room with nothing in it yet, and a few words from his book to begin with.
private struct NewRoom: View {
  let store: ThinkAppStore

  var body: some View {
    let folder = store.selectedFolder?.shortName ?? "Developer"
    let look = ThinkTheme.folderTagStyle(for: folder)
    let engine = [store.selectedEngine.map { $0.label ?? $0.shortLabel }, store.selectedModel.map { $0.label ?? $0.shortLabel }]
      .compactMap { $0 }.joined(separator: " · ")
    VStack(spacing: 12) {
      HStack(spacing: 6) {
        Circle().fill(look.dot).frame(width: 7, height: 7)
        Text(store.mode == .raw ? "RAW · \(folder)" : folder)
          .font(.system(size: 11.5, weight: .bold))
          .tracking(0.5)
          .foregroundStyle(look.fg)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 5)
      .background(look.bg, in: Capsule())

      Text("Write a spell")
        .font(.system(size: 28, weight: .semibold, design: .serif))
        .foregroundStyle(ThinkTheme.ink)

      if !engine.isEmpty {
        Text(engine).font(.subheadline).foregroundStyle(ThinkTheme.inkSecondary)
      }

      Button.wand {
        store.showingBook = true
      } label: {
        Text("Click a magic word to read it. Write **[[a word]]** to teach it.")
          .font(.subheadline)
          .foregroundStyle(ThinkTheme.teal)
      }
      .buttonStyle(.plain)
      .padding(.top, 6)

      HStack(spacing: 8) {
        ForEach(["my self", "spell", "word."], id: \.self) { word in
          Button.wand {
            store.inspectingWord = WordInspection(word: word, context: "")
          } label: {
            Text(word)
              .font(.system(size: 12.5, weight: .semibold, design: .serif))
              .foregroundStyle(ThinkTheme.teal)
              .padding(.horizontal, 12)
              .padding(.vertical, 6)
              .background(ThinkTheme.teal.opacity(0.09), in: Capsule())
              .overlay(Capsule().stroke(ThinkTheme.teal.opacity(0.22), lineWidth: 1))
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.top, 4)

      if !store.wand.tray.isEmpty {
        Button.wand {
          store.showingTray = true
        } label: {
          Label("Use a held quote (\(store.wand.tray.count))", systemImage: "tray")
        }
        .buttonStyle(.bordered)
        .padding(.top, 6)
      }
    }
    .frame(maxWidth: .infinity)
  }
}
