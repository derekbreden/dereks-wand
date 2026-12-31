#if canImport(ThinkCore)
import SwiftUI
import ThinkCore

extension ComposeSheetFocus {
    var attentionField: String {
        switch self {
        case .spell: "spell"
        case .rambling: "rambling"
        case .quote(let id): "quote:" + id.uuidString
        case .quoteRambling(let id): "quote rambling:" + id.uuidString
        }
    }
}

extension ThinkAppStore {
    func rememberDraft(restored: Bool = false) {
        let fields = Dictionary(uniqueKeysWithValues: draftFields.map { ($0.key.attentionField, $0.value.text) })
        let origin = Attention.Place(screen: Attention.shared.overlay ?? (currentSession == nil ? "New spell" : "Room"),
                                     engine: currentSession?.engine ?? selectedEngineId, session: currentSession?.id)
        Attention.shared.draft(currentDraftKey(), fields: fields, restored: restored, from: origin)
    }

    func rememberQuote(_ quote: QuoteItem, intent: String) {
        let current = Attention.shared.place
        let source = Attention.Place(screen: current.screen, engine: quote.sourceEngine ?? current.engine,
                                     session: quote.sourceSessionID ?? current.session)
        Attention.shared.record("quote", target: "excerpt", text: quote.excerpt,
                                detail: ["quote": quote.id.uuidString, "intent": intent,
                                         "role": quote.sourceRole == .user ? "user" : "assistant"],
                                message: quote.sourceMessageID, from: source)
    }
}

/// Follow the currently displayed room including back swipes and streams
/// that acquired an ID after the room opened. Neither case implies a read.
struct WandAttention: ViewModifier {
    let store: ThinkAppStore

    private struct Place: Equatable {
        var screen: String
        var engine: String?
        var session: String?
    }

    private var place: Place {
        guard store.isPaired else { return Place(screen: "") }
        #if os(iOS)
        if store.navPath.isEmpty { return Place(screen: "Desk") }
        #endif
        return Place(screen: store.currentSession == nil ? "New spell" : "Room",
                     engine: store.currentSession?.engine ?? store.selectedEngineId,
                     session: store.currentSession?.id)
    }

    func body(content: Content) -> some View {
        content.attentionSurface()
            .onChange(of: place, initial: true) { _, next in
                let attention = Attention.shared
                if next.screen.isEmpty {
                    attention.unpair()
                    return
                }
                #if os(iOS)
                attention.start(app: "wand") { [weak store = store] in
                    guard let store, store.isPaired,
                          let url = await store.api.currentServerURL(),
                          let token = await store.api.currentDeviceToken() else { return nil }
                    return (url, token)
                }
                #else
                attention.start(app: "wand")
                #endif
                attention.context(screen: next.screen, engine: next.engine, session: next.session)
            }
            .onReceive(NotificationCenter.default.publisher(for: .attentionActive)) { _ in
                if store.isPaired && place.screen != "Desk" { store.rememberDraft(restored: true) }
            }
    }
}
#endif
