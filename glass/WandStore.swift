import Foundation
import SwiftUI
import ThinkCore

/// Analysis lives with the draft, so the small and full-height editors agree on
/// what will travel with the order. Only a response for the exact draft is used.
@MainActor
@Observable
final class WandBook {
  var charms: [Charm] = []
  var tray: [QuoteItem] = []
  private(set) var analysis: [ComposeSheetFocus: DraftAnalysis] = [:]
  private var inputs: [ComposeSheetFocus: WandDraft] = [:]
  private var work: [ComposeSheetFocus: Task<Void, Never>] = [:]
  var unavailable = false

  func analyze(_ fields: [ComposeSheetFocus: WandDraft], api: ThinkAPIClient, force: Bool = false) {
    for key in Set(inputs.keys).union(fields.keys) where force || inputs[key] != fields[key] {
      work[key]?.cancel()
      work[key] = nil
      inputs[key] = fields[key]
      analysis[key] = nil
      guard let draft = fields[key], !draft.text.isEmpty else { continue }
      work[key] = Task { [weak self] in
        do {
          try await Task.sleep(for: .milliseconds(160))
          let response = try await api.analyze(draft.text, spans: draft.spans)
          guard let self, !Task.isCancelled, inputs[key] == draft else { return }
          analysis[key] = response
          unavailable = false
        } catch {
          if !Task.isCancelled { self?.unavailable = true }
        }
      }
    }
  }
}

extension ThinkAppStore {
  var draftFields: [ComposeSheetFocus: WandDraft] {
    var fields: [ComposeSheetFocus: WandDraft] = [.spell: composer.spell, .rambling: composer.rambling]
    for quote in stagedQuotes {
      fields[.quote(quote.id)] = quote.reply.spell
      fields[.quoteRambling(quote.id)] = quote.reply.rambling
    }
    return fields
  }

  var bookReadings: [BookReading] {
    var seen = Set<String>()
    let fields = stagedQuotes.map { ComposeSheetFocus.quote($0.id) } + [.spell]
      + stagedQuotes.map { ComposeSheetFocus.quoteRambling($0.id) } + [.rambling]
    return fields
      .flatMap { wand.analysis[$0]?.readings ?? [] }
      .filter { seen.insert($0.word).inserted }
  }

  func refreshWand() async {
    let session = wand
    async let loadBook = try? api.charms()
    async let loadTray = try? api.tray()
    if let book = await loadBook, session === wand, isPaired {
      wand.charms = book
      wand.analyze(draftFields, api: api, force: true)
    }
    if let tray = await loadTray, session === wand, isPaired { wand.tray = tray }
  }

  /// Apply an edit to the main draft or to this occurrence of a quotation.
  /// A late voice result for a removed quote must never fall through to the main draft.
  private func editDraft(_ field: ComposeSheetFocus, _ edit: (inout TangentDraft) -> Void) {
    if let id = field.quoteID {
      guard let index = stagedQuotes.firstIndex(where: { $0.id == id }) else { return }
      edit(&stagedQuotes[index].reply)
    } else {
      edit(&composer)
    }
    scheduleDraftSync()
  }

  func updateField(_ field: ComposeSheetFocus, _ text: String) {
    editDraft(field) { draft in
      if field.isRambling { draft.rambling = draft.rambling.editing(text) }
      else { draft.editSpell(text) }
    }
  }

  func replaceField(_ field: ComposeSheetFocus, with part: WandDraft) {
    editDraft(field) { draft in
      if field.isRambling { draft.rambling = part } else { draft.spell = part }
    }
  }

  func paste(_ text: String, into field: ComposeSheetFocus, replacing range: NSRange) -> Int? {
    var next: TangentDraft
    if let id = field.quoteID {
      guard let quote = stagedQuotes.first(where: { $0.id == id }) else { return nil }
      next = quote.reply
    } else {
      next = composer
    }
    guard let caret = next.paste(text, inRambling: field.isRambling, replacing: range) else { return nil }
    if !field.isRambling, voice.state != .idle, voice.target.isRambling, voice.target.quoteID == field.quoteID {
      showTransientToast("Finish dictating before pasting both parts.")
      return range.location
    }
    editDraft(field) { $0 = next }
    return caret
  }

  func makeQuote(_ text: String, id: String, role: MessageRole, author: String? = nil) -> QuoteItem {
    let engine = currentSession?.engine ?? selectedEngineId
    let name = role == .user ? "You" : engine.map { shortEngineLabel($0) }
    return QuoteItem(excerpt: text, sourceMessageID: id, sourceRole: role, sourceEngine: engine,
                     sourceSessionID: currentSession?.id, author: author ?? name)
  }

  func hold(_ quote: QuoteItem, removeFromDraft: Bool = false) {
    rememberQuote(quote, intent: "hold")
    let draftKey = currentDraftKey()
    let session = wand
    Task {
      do {
        let tray = try await api.tray(holding: quote)
        guard session === wand && isPaired else { return }
        wand.tray = tray
        if removeFromDraft && draftKey == currentDraftKey() && stagedQuotes.contains(quote) {
          removeQuote(id: quote.id)
        }
        showTransientToast("Held in Spell Tray")
      } catch {
        showTransientToast("Couldn’t hold this quote. \(error.localizedDescription)")
      }
    }
  }

  func stageHeld(_ item: QuoteItem) {
    rememberQuote(item, intent: "stage held")
    let quote = stagedQuotes.contains(where: { $0.id == item.id }) ? item.anotherOrder(includingReply: true) : item
    stagedQuotes.append(quote)
    isQuoteDeckCollapsed = false
    scheduleDraftSync()
  }

  /// Only move quotes and their own replies. Other writing stays in its room.
  func beginFreshCast(engine: String, carrying heldQuote: QuoteItem? = nil) async {
    guard voice.state == .idle else { return }
    let folder = selectedFolder
    let carried = heldQuote.map { [$0] } ?? stagedQuotes
    let sameDraft = currentSession == nil && activeRunId == nil && heldQuote == nil
    if !sameDraft && heldQuote == nil {
      stagedQuotes = []
      scheduleDraftSync()
    }
    showComposeSheet = false
    let targetMode: ThinkMode = engine == "raw" ? .raw : .think
    if sameDraft {
      mode = targetMode
      enteredRoom(isNew: true)
    } else {
      await startFreshRoom(modeOverride: targetMode, in: folder)
      for quote in carried { stageHeld(quote) }
    }
    syncEngineSelection(preferredEngineId: engine, preferredModelId: nil, preferredEffort: nil)
  }
}
