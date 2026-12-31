import SwiftUI
import ThinkCore
import UIKit

/// As tall as what is inside, up to a limit. A stack can't squeeze it, so nothing in it is cut in half.
struct AtMost: Layout {
  let height: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

private extension QuoteItem {
  var isCode: Bool { cleanExcerpt.hasPrefix("```") && cleanExcerpt.hasSuffix("\n```") }

  /// The passage as it looked where he took it.
  var passage: Text {
    guard isCode else { return Text(cleanExcerpt) }
    return Text(cleanExcerpt.split(separator: "\n", omittingEmptySubsequences: false).dropFirst().dropLast().joined(separator: "\n"))
      .fontDesign(.monospaced)
  }
}

/// Compact, breathable Multi-Quote Deck docked right above the composer while browsing the thread.
/// Keeps pulling quotes effortless (including bare quotes and repeated pulls on the same passage)
/// and opens the full-height `ComposeSheetView` the moment you want to type — never trapping you
/// inside cramped inline boxes above the keyboard.
struct QuoteDeckView: View {
  let store: ThinkAppStore
  @Binding var quotes: [QuoteItem]
  @Binding var isCollapsed: Bool
  let forceCompactForKeyboard: Bool
  let onOpenCompose: (ComposeSheetFocus) -> Void
  let onRemoveQuote: (UUID) -> Void
  let onClearAll: () -> Void

  @State private var expandedQuoteIDs: Set<UUID> = []

  private var effectivelyCollapsed: Bool {
    isCollapsed || forceCompactForKeyboard
  }

  private func repeatOrdinal(at index: Int) -> Int? {
    let target = quotes[index].cleanExcerpt
    let total = quotes.filter { $0.cleanExcerpt == target }.count
    guard total > 1 else { return nil }
    return quotes.prefix(index + 1).filter { $0.cleanExcerpt == target }.count
  }

  var body: some View {
    if !quotes.isEmpty {
      VStack(spacing: 0) {
        // Deck header bar
        HStack(spacing: 8) {
          Button.wand {
            if forceCompactForKeyboard {
              if let first = quotes.first {
                onOpenCompose(first.replyFocus)
              }
            } else {
              withAnimation(.snappy(duration: 0.22)) {
                isCollapsed.toggle()
              }
            }
          } label: {
            HStack(spacing: 6) {
              Image(systemName: "quote.bubble.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(ThinkTheme.chat)
              Text(quotes.count == 1 ? "1 quote" : "\(quotes.count) quotes")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(ThinkTheme.ink)
              if effectivelyCollapsed { QuoteReplyKinds(quotes: quotes) }
              if !forceCompactForKeyboard {
                Image(systemName: isCollapsed ? "chevron.up" : "chevron.down")
                  .font(.system(size: 11, weight: .semibold))
                  .foregroundStyle(ThinkTheme.inkTertiary)
              }
            }
          }
          .buttonStyle(.plain)

          Spacer()

          Button.wand {
            if let first = quotes.first {
              onOpenCompose(first.replyFocus)
            }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "square.and.pencil")
                .font(.system(size: 11.5, weight: .semibold))
              Text("Write")
                .font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(ThinkTheme.chat)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(ThinkTheme.chat.opacity(0.13), in: Capsule())
          }
          .buttonStyle(.plain)

          Menu {
            FreshCastMenu(store: store)
            if quotes.count == 1, let first = quotes.first {
              Button.wand("Hold in Spell Tray", systemImage: "tray") { store.hold(first, removeFromDraft: true) }
            }
          } label: {
            Image(systemName: "arrow.up.forward.square")
              .foregroundStyle(ThinkTheme.teal).frame(width: 28, height: 28)
          }
          .accessibilityLabel("Cast in a fresh room or hold")
          .simultaneousGesture(TapGesture().onEnded { WandTaps.shared.tap() })
          Button.wand("Clear") {
            withAnimation(.snappy(duration: 0.2)) {
              onClearAll()
            }
          }
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(ThinkTheme.inkSecondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)

        if !effectivelyCollapsed {
          Divider().overlay(ThinkTheme.border)

          AtMost(height: 256) {
            ViewThatFits(in: .vertical) {
              cards
              ScrollViewReader { proxy in
                ScrollView { cards }
                  .defaultScrollAnchor(.bottom)
                  .onChange(of: quotes) { old, now in
                    // The one he just took, or the one he is speaking into.
                    if now.count > old.count { proxy.scrollTo(now.last?.id, anchor: .bottom) }
                    else if let speaking { proxy.scrollTo(speaking, anchor: .bottom) }
                  }
                  .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.04),
                                               .init(color: .black, location: 0.96), .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom))
              }
            }
          }
        }
      }
      .background(ThinkTheme.surfaceSubtle.opacity(0.65), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .stroke(ThinkTheme.border, lineWidth: 1)
      )
      .transition(.move(edge: .bottom).combined(with: .opacity))
    }
  }

  private var speaking: UUID? {
    store.voice.state == .idle ? nil : store.voice.target.quoteID
  }

  private var cards: some View {
    VStack(spacing: 8) {
      ForEach(Array(quotes.enumerated()), id: \.element.id) { index, q in
        quoteSummaryCard(index: index, q: q)
      }
    }
    .padding(10)
    .fixedSize(horizontal: false, vertical: true)  // The bar beside a passage would stretch to fill the deck.
  }

  @ViewBuilder
  private func quoteSummaryCard(index: Int, q: QuoteItem) -> some View {
    let isExpanded = expandedQuoteIDs.contains(q.id)
    let isDictatingThis = speaking == q.id
    let repeatNum = repeatOrdinal(at: index)

    VStack(alignment: .leading, spacing: 7) {
      // Quoted excerpt row
      HStack(alignment: .top, spacing: 8) {
        RoundedRectangle(cornerRadius: 2)
          .fill(ThinkTheme.chat.opacity(0.75))
          .frame(width: 3)

        Button.wand {
          withAnimation(.snappy(duration: 0.18)) {
            if isExpanded {
              expandedQuoteIDs.remove(q.id)
            } else {
              expandedQuoteIDs.insert(q.id)
            }
          }
        } label: {
          VStack(alignment: .leading, spacing: 2) {
            if quotes.count > 1 || repeatNum != nil {
              HStack(spacing: 5) {
                Text("QUOTE \(index + 1)")
                  .font(.system(size: 9.5, weight: .bold))
                  .tracking(0.5)
                  .foregroundStyle(ThinkTheme.inkTertiary)
                if let repeatNum {
                  Text("· #\(repeatNum) ON SAME QUOTE")
                    .font(.system(size: 9.5, weight: .bold))
                    .tracking(0.4)
                    .foregroundStyle(ThinkTheme.chat)
                }
              }
            }
            q.passage
              .font(.system(size: 13))
              .foregroundStyle(ThinkTheme.inkSecondary)
              .lineLimit(isExpanded ? nil : 2)
              .multilineTextAlignment(.leading)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .buttonStyle(.plain)

        Button.wand {
          store.hold(q, removeFromDraft: true)
        } label: {
          Image(systemName: "tray.and.arrow.down").frame(width: 28, height: 28)
        }
        .foregroundStyle(ThinkTheme.teal)
        .accessibilityLabel("Hold in Spell Tray")

        Button.wand {
          withAnimation(.snappy(duration: 0.18)) {
            onRemoveQuote(q.id)
          }
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(ThinkTheme.inkTertiary)
            .frame(width: 24, height: 24)
            .background(ThinkTheme.surfaceSubtle, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove quote \(index + 1)")
      }

      TangentEditor(store: store, focused: .constant(nil), quote: q, openForWriting: onOpenCompose)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 9, style: .continuous)
            .stroke(isDictatingThis ? ThinkTheme.danger : ThinkTheme.border, lineWidth: 1)
        )
    }
    .padding(10)
    .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 11, style: .continuous)
        .stroke(ThinkTheme.border, lineWidth: 1)
    )
  }
}

// MARK: - Spacious Full-Height Compose Sheet (Multi-Quote & Long-Form Writing Canvas)

struct ComposeSheetView: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss

  @State private var focusedField: ComposeSheetFocus?
  @State private var expandedQuoteIDs: Set<UUID> = []

  private var navigationTitleText: String {
    if store.stagedQuotes.isEmpty { return "Compose" }
    return store.stagedQuotes.count == 1 ? "1 Quote" : "\(store.stagedQuotes.count) Quotes"
  }

  private var primaryActionLabel: String {
    if store.activeRunId != nil { return "Steer" }
    return store.stagedQuotes.isEmpty ? "Cast" : "Cast here"
  }

  private var orderedFields: [ComposeSheetFocus] {
    store.stagedQuotes.flatMap { [ComposeSheetFocus.quote($0.id), .quoteRambling($0.id)] } + [.spell, .rambling]
  }

  private func repeatOrdinal(at index: Int) -> Int? {
    guard index >= 0 && index < store.stagedQuotes.count else { return nil }
    let target = store.stagedQuotes[index].cleanExcerpt
    let total = store.stagedQuotes.filter { $0.cleanExcerpt == target }.count
    guard total > 1 else { return nil }
    return store.stagedQuotes.prefix(index + 1).filter { $0.cleanExcerpt == target }.count
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        if store.voice.state != .idle || store.voice.errorMessage != nil {
          sheetVoiceBar
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 4)
        }

        if let trouble = store.sendTrouble {
          TroubleBox(words: trouble) { await store.retrySend() }
            .padding(.horizontal, 16)
            .padding(.top, 8)
        }

        DraftDetails(store: store).padding(.horizontal)
        writingCanvas
        if focusedField != nil { writingBar }
      }
      .background(ThinkTheme.surface.ignoresSafeArea())
      .navigationTitle(navigationTitleText)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button.wand("Done") {
            store.flushDraftImmediately()
            dismiss()
          }
          .foregroundStyle(ThinkTheme.ink)
        }

        ToolbarItemGroup(placement: .confirmationAction) {
          if store.activeRunId != nil {
            Button.wand("Queue") {
              Task { await store.sendComposer(delivery: "queue") }
            }
            .font(.subheadline.weight(.semibold))
            .disabled(!store.canSendComposer)
          }

          Button.wand {
            Task { await store.sendComposer(delivery: "default") }
          } label: {
            Text(primaryActionLabel)
              .fontWeight(.semibold)
              .foregroundStyle(store.canSendComposer ? ThinkTheme.teal : ThinkTheme.inkSecondary)
          }
          .buttonStyle(.plain)
          .disabled(!store.canSendComposer)
        }
      }
    }
    .presentationDetents([.large])
    .presentationDragIndicator(.visible)
    .onAppear {
      let target = store.composeFocusTarget
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
        focusedField = target
      }
    }
    .onChange(of: store.composeFocusTarget) { _, next in
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
        focusedField = next
      }
    }
    .onDisappear {
      store.flushDraftImmediately()
    }
  }

  /// Under his writing and on top of the keyboard, so it covers neither.
  private var writingBar: some View {
    HStack(spacing: 4) {
      Group {
        Button.wand { moveFocus(delta: -1) } label: { Image(systemName: "chevron.up").frame(width: 40, height: 44) }
          .disabled(!canMoveFocus(delta: -1))
          .accessibilityLabel("Part above")
        Button.wand { moveFocus(delta: 1) } label: { Image(systemName: "chevron.down").frame(width: 40, height: 44) }
          .disabled(!canMoveFocus(delta: 1))
          .accessibilityLabel("Part below")
      }
      .foregroundStyle(ThinkTheme.inkSecondary)

      if let quoteID = focusedField?.quoteID {
        Button.wand("Again", systemImage: "plus.square.on.square") {
          store.duplicateQuote(id: quoteID)
        }
        .font(.system(size: 13, weight: .semibold))
        .frame(height: 44)
        .padding(.leading, 8)
      }

      Spacer()

      Button.wand { focusedField = nil } label: {
        Image(systemName: "keyboard.chevron.compact.down").frame(width: 44, height: 44)
      }
      .foregroundStyle(ThinkTheme.inkSecondary)
      .accessibilityLabel("Hide keyboard")
    }
    .padding(.horizontal, 10)
    .background(ThinkTheme.surface)
    .overlay(alignment: .top) { Divider().overlay(ThinkTheme.border) }
  }

  // MARK: - Full-screen draft with optional quote replies

  private var writingCanvas: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          ForEach(Array(store.stagedQuotes.enumerated()), id: \.element.id) { index, item in
            spaciousQuoteSection(index: index, q: item)
          }

          if !store.stagedQuotes.isEmpty {
            Divider().overlay(ThinkTheme.border)
          }
          TangentEditor(store: store, focused: $focusedField, expanded: true)
            .padding(12)
            .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ThinkTheme.border))
          if !store.pendingAttachments.isEmpty {
            Text("\(store.pendingAttachments.count) attachment\(store.pendingAttachments.count == 1 ? "" : "s")")
              .font(.caption).foregroundStyle(ThinkTheme.inkSecondary)
          }
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 36)
      }
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: focusedField) { _, target in
        guard let target else { return }
        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(target) }
      }
      // The line he is writing stays in sight as his words grow and as the keyboard comes up.
      .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidChangeNotification)) { note in
        (note.object as? UITextView)?.keepCaretInSight()
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
        UITextView.writing?.keepCaretInSight()
      }
    }
  }

  @ViewBuilder
  private func spaciousQuoteSection(index: Int, q: QuoteItem) -> some View {
    let isExpanded = expandedQuoteIDs.contains(q.id)
    let isFocused = focusedField?.quoteID == q.id
    let isDictatingThis = store.voice.state != .idle && store.voice.target.quoteID == q.id
    let repeatNum = repeatOrdinal(at: index)

    VStack(alignment: .leading, spacing: 10) {
      // Clean quoted reference block
      HStack(alignment: .top, spacing: 10) {
        RoundedRectangle(cornerRadius: 2)
          .fill(ThinkTheme.chat)
          .frame(width: 3)

        Button.wand {
          withAnimation(.snappy(duration: 0.18)) {
            if isExpanded {
              expandedQuoteIDs.remove(q.id)
            } else {
              expandedQuoteIDs.insert(q.id)
            }
          }
        } label: {
          VStack(alignment: .leading, spacing: 3) {
            if store.stagedQuotes.count > 1 || repeatNum != nil {
              HStack(spacing: 6) {
                Text("QUOTE \(index + 1)")
                  .font(.system(size: 10, weight: .bold))
                  .tracking(0.6)
                  .foregroundStyle(ThinkTheme.chat)
                if let repeatNum {
                  Text("· #\(repeatNum) ON SAME QUOTE")
                    .font(.system(size: 10, weight: .bold))
                    .tracking(0.5)
                    .foregroundStyle(ThinkTheme.inkSecondary)
                }
              }
            }
            Group {
              if isExpanded {
                q.passage
              } else {
                AtMost(height: 190) {
                  ViewThatFits(in: .vertical) {
                    q.passage
                    VStack(alignment: .leading, spacing: 4) {
                      q.passage.lineLimit(8)
                      Text("Show all of it").font(.system(size: 13, weight: .semibold)).foregroundStyle(ThinkTheme.chat)
                    }
                  }
                }
              }
            }
            .font(.system(size: 14.5))
            .foregroundStyle(ThinkTheme.inkSecondary)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .buttonStyle(.plain)

        Button.wand {
          withAnimation(.snappy(duration: 0.18)) {
            store.removeQuote(id: q.id)
          }
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(ThinkTheme.inkTertiary)
            .frame(width: 28, height: 28)
            .background(ThinkTheme.surfaceSubtle, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove quote \(index + 1)")
      }
      .padding(11)
      .background(ThinkTheme.surfaceSubtle.opacity(0.6), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

      TangentEditor(store: store, focused: $focusedField, expanded: true, quote: q)
        .padding(12)
        .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .stroke(
              isDictatingThis ? ThinkTheme.danger : (isFocused ? ThinkTheme.chat : ThinkTheme.border),
              lineWidth: (isFocused || isDictatingThis) ? 1.5 : 1
            )
        )
      HStack {
        Button.wand("Again", systemImage: "plus.square.on.square") { store.duplicateQuote(id: q.id) }
        Spacer()
        Button.wand("Hold", systemImage: "tray") { store.hold(q, removeFromDraft: true) }
        Spacer()
        FreshCastMenu(store: store)
      }
      .font(.caption.weight(.semibold))
    }
  }

  private var sheetVoiceBar: some View {
    HStack(spacing: 10) {
      if let err = store.voice.errorMessage {
        Image(systemName: "exclamationmark.triangle.fill")
          .foregroundStyle(ThinkTheme.danger)
        Text(err)
          .font(.system(size: 12.5, weight: .medium))
          .foregroundStyle(ThinkTheme.danger)
          .fixedSize(horizontal: false, vertical: true)
        Spacer()
        Button.wand("Dismiss") { store.voice.errorMessage = nil }
          .font(.system(size: 12, weight: .semibold))
      } else {
        PulsingLiveDot(color: ThinkTheme.danger, size: 8)
        Text(store.dictationLabel)
          .font(.system(size: 12.5, weight: .semibold))
          .foregroundStyle(ThinkTheme.ink)
          .lineLimit(1)
        Spacer()
        Button.wand("Cancel") { store.cancelVoiceDictation() }
          .font(.system(size: 12.5, weight: .semibold))
          .foregroundStyle(ThinkTheme.inkSecondary)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(ThinkTheme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.danger.opacity(0.25), lineWidth: 1))
  }

  private func canMoveFocus(delta: Int) -> Bool {
    guard let cur = focusedField, let idx = orderedFields.firstIndex(of: cur) else { return false }
    let next = idx + delta
    return next >= 0 && next < orderedFields.count
  }

  private func moveFocus(delta: Int) {
    guard let cur = focusedField, let idx = orderedFields.firstIndex(of: cur) else { return }
    let next = idx + delta
    guard next >= 0 && next < orderedFields.count else { return }
    focusedField = orderedFields[next]
  }
}

private extension UITextView {
  /// The one he is writing in.
  static var writing: UITextView? {
    found = nil
    UIApplication.shared.sendAction(#selector(UIResponder.sayWhoIsWriting), to: nil, from: nil, for: nil)
    return found
  }

  static weak var found: UITextView?

  func keepCaretInSight() {
    guard isFirstResponder, let caret = selectedTextRange?.end else { return }
    var view = superview
    while let next = view, !(next is UIScrollView) { view = next.superview }
    guard let page = view as? UIScrollView else { return }
    // Its new height is only laid out after this change.
    DispatchQueue.main.async { [weak self, weak page] in
      guard let self, let page else { return }
      page.layoutIfNeeded()
      page.scrollRectToVisible(convert(caretRect(for: caret), to: page).insetBy(dx: 0, dy: -16), animated: false)
    }
  }
}

private extension UIResponder {
  @objc func sayWhoIsWriting() { UITextView.found = self as? UITextView }
}
