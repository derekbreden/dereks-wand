import PhotosUI
import SwiftUI
import ThinkCore
import UIKit

struct RoomView: View {
  @Bindable var store: ThinkAppStore
  @State private var selectedPhotoItems: [PhotosPickerItem] = []
  @State private var showPhotosPicker = false
  @State private var showCameraPicker = false
  @State private var showFilePicker = false
  @State private var composerFocus: ComposeSheetFocus?
  /// Held by the room so ↓ can sit beside Send, off the words he is reading.
  @State private var scrollController = TranscriptScrollController()

  var body: some View {
    ZStack(alignment: .top) {
      ThinkTheme.surface.ignoresSafeArea()

      VStack(spacing: 0) {
        roomBar
        Divider().overlay(ThinkTheme.border)

        if store.isOffline {
          HStack(spacing: 8) {
            Circle().fill(ThinkTheme.code).frame(width: 7, height: 7)
            Text(store.offlineMessage)
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(ThinkTheme.code)
              .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button.wand("Retry") {
              Task { await store.resumeFromBackground(forceReattach: true) }
            }
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(ThinkTheme.code)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 7)
          .background(ThinkTheme.code.opacity(0.10))
        }

        // Reading Room — isolated from composer/voice/poll redraws with zero-fight UIScrollView physics
        RoomTranscriptView(
          store: store,
          scrollController: scrollController,
          messages: store.messages,
          sessionKey: store.currentSession?.compositeKey ?? "new",
          place: store.roomPlace,
          emptyMode: store.mode,
          emptyFolderName: store.selectedFolder?.shortName ?? "Developer",
          emptyEngineSubtitle: {
            guard let eng = store.selectedEngine else { return "" }
            return [eng.label ?? eng.shortLabel, store.selectedModel?.label ?? store.selectedModel?.shortLabel]
              .compactMap { $0 }
              .joined(separator: " · ")
          }()
        )

        composerFooter
      }
    }
    .navigationBarBackButtonHidden(true)
    .toolbar(.hidden, for: .navigationBar)
    .photosPicker(
      isPresented: $showPhotosPicker,
      selection: $selectedPhotoItems,
      maxSelectionCount: 10,
      matching: .images
    )
    .onChange(of: selectedPhotoItems) { _, items in
      guard !items.isEmpty else { return }
      selectedPhotoItems = []
      let target = store.attachmentTarget()
      Task {
        for item in items {
          if let data = try? await item.loadTransferable(type: Data.self) {
            let ext = item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg"
            let mime = item.supportedContentTypes.first?.preferredMIMEType ?? "image/jpeg"
            await store.uploadAttachment(data: data, filename: "photo-\(Int(Date().timeIntervalSince1970)).\(ext)", mimeType: mime, to: target)
          }
        }
      }
    }
    .sheet(isPresented: $showCameraPicker) {
      CameraCapturePicker { data, filename in
        let target = store.attachmentTarget()
        Task { await store.uploadAttachment(data: data, filename: filename, mimeType: "image/jpeg", to: target) }
      }
    }
    .sheet(isPresented: $showFilePicker) {
      DocumentFilePicker { files in
        let target = store.attachmentTarget()
        Task {
          for (data, name, mime) in files {
            await store.uploadAttachment(data: data, filename: name, mimeType: mime, to: target)
          }
        }
      }
    }
  }

  // MARK: - Fixed-Height Room Bar

  private var roomBar: some View {
    HStack(spacing: 8) {
      Button.wand {
        composerFocus = nil
        store.popToDesk()
      } label: {
        HStack(spacing: 4) {
          Image(systemName: "chevron.left")
            .font(.system(size: 14, weight: .semibold))
          Text("Desk")
            .font(.system(size: 14.5, weight: .semibold))
          let otherCount = store.otherRunningSessions.count
          if otherCount > 0 {
            Text("\(otherCount)")
              .font(.system(size: 11, weight: .bold).monospacedDigit())
              .foregroundStyle(.white)
              .padding(.horizontal, 5.5)
              .padding(.vertical, 1.5)
              .background(ThinkTheme.liveButtonBg, in: Capsule())
          }
        }
        .foregroundStyle(ThinkTheme.ink)
        .padding(.horizontal, 11)
        .frame(height: 36)
        .background(ThinkTheme.surfaceSubtle, in: Capsule())
      }
      .buttonStyle(.plain)

      Spacer(minLength: 4)

      let hasStarted = store.currentSession != nil || !store.messages.isEmpty || store.activeRunId != nil
      if store.currentSession != nil {
        // Started room: Derek's own last words (tap to rename the room)
        Button.wand {
          composerFocus = nil
          store.beginRenameCurrentRoom()
        } label: {
          titleCard(
            folderName: store.folderShortName(for: store.currentSession?.cwd ?? store.selectedFolder?.path),
            isRunning: store.currentRoomIsRunning,
            showRenameIcon: true
          )
        }
        .buttonStyle(.plain)
        .accessibilityHint("Tap to rename room.")
        .overlay(alignment: .topTrailing) { escapeButton }
        .frame(maxWidth: 274, alignment: .trailing)
      } else if hasStarted {
        // Brief handoff right after sending first prompt before session ID arrives
        titleCard(
          folderName: store.selectedFolder?.shortName ?? "Developer",
          isRunning: store.activeRunId != nil || store.messages.last?.status == .streaming,
          showRenameIcon: false
        )
        .overlay(alignment: .topTrailing) { escapeButton }
        .frame(maxWidth: 274, alignment: .trailing)
      } else {
        // Brand-new room before start: configure folder / engine / model
        Button.wand {
          store.showRoomSettingsSheet = true
        } label: {
          HStack(spacing: 5) {
            let folderName = store.selectedFolder?.shortName ?? "Developer"
            Circle()
              .fill(ThinkTheme.folderTagStyle(for: folderName).dot)
              .frame(width: 6.5, height: 6.5)
            Text(store.roomPillContextText)
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(ThinkTheme.inkSecondary)
              .lineLimit(1)
            Image(systemName: "chevron.down")
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(ThinkTheme.inkTertiary)
          }
          .padding(.horizontal, 12)
          .frame(height: 36)
          .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("New room setup")
        .frame(maxWidth: 274, alignment: .trailing)
        .modifier(BriefNote(words: store.toastMessage, alignment: .trailing))
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .frame(minHeight: 54)
    .fixedSize(horizontal: false, vertical: true)
    .background(ThinkTheme.surface)
  }

  private var escapeCapsule: some View {
    HStack(spacing: 4) {
      Image(systemName: "escape").font(.system(size: 10.5, weight: .bold))
      Text("Escape").font(.system(size: 11.5, weight: .semibold))
    }
    .foregroundStyle(ThinkTheme.teal)
    .padding(.horizontal, 8)
    .frame(height: 22)
    .background(ThinkTheme.teal.opacity(0.14), in: Capsule())
    .fixedSize()
  }

  /// Escape sits on the spell it escapes. Beside the card it took half the width from his words.
  @ViewBuilder
  private var escapeButton: some View {
    if let target = store.escapableSpell {
      Button.wand {
        Task { await store.escapeSpell(target) }
      } label: {
        escapeCapsule
          .padding(.top, 10)
          .padding(.trailing, 6)
          .padding(.leading, 12)
          .padding(.bottom, 6)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(store.escapeBusy)
      .accessibilityLabel("Escape")
      .accessibilityHint("Ask " + store.shortEngineLabel(target.engine) + " to read this spell as rambling and keep working.")
      .padding(.top, -6)
    }
  }

  /// The start of his own last words, two whole lines of them. It keeps one size whether or
  /// not the agent is working, so the bar never moves and no letter is cut.
  private func titleCard(folderName: String, isRunning: Bool, showRenameIcon: Bool) -> some View {
    let spell = store.runSpell
    let words = spell?.ownWords ?? store.lastUserMessagePreview
    let subtitle = spell.map { spell in
      store.shortEngineLabel(spell.engine) + (spell.escaped ? " · As rambling" : " · Under spell")
    } ?? store.liveRambleContext ?? store.roomPillContextText
    let shown = !words.isEmpty ? words : !store.currentRoomTitle.isEmpty ? store.currentRoomTitle
      : store.isOpeningRoom ? "Opening…" : store.roomTrouble == nil ? "No words yet" : "Not opened"

    return VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 5) {
        if isRunning {
          PulsingLiveDot(color: ThinkTheme.live, size: 6)
        }
        Circle()
          .fill(ThinkTheme.folderTagStyle(for: folderName).dot)
          .frame(width: 6, height: 6)
        Text(subtitle)
          .font(.system(size: 10.5, weight: .semibold))
          .foregroundStyle(ThinkTheme.inkSecondary)
          .lineLimit(1)
        Spacer(minLength: 4)
        if store.escapableSpell != nil {
          // Its room on the line. The button itself lies over the card.
          escapeCapsule.hidden()
        } else if showRenameIcon {
          Image(systemName: "pencil")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(ThinkTheme.inkTertiary)
        }
      }
      .frame(height: 22)

      Text(MarkedWords.header(in: store.messages, spell: spell)?.preview(shown, size: 12.5) ?? AttributedString(shown))
        .font(.system(size: 12.5, weight: .medium))
        .foregroundStyle(words.isEmpty ? ThinkTheme.inkSecondary : ThinkTheme.ink)
        .lineSpacing(1)
        .lineLimit(2, reservesSpace: true)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .modifier(BriefNote(words: store.toastMessage, alignment: .topLeading))
    }
    .padding(.leading, 11)
    .padding(.trailing, store.escapableSpell == nil ? 11 : 6)
    .padding(.top, 4)
    .padding(.bottom, 6)
    .background(ThinkTheme.userBubble, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .stroke(ThinkTheme.userBubbleBorder, lineWidth: 1)
    )
  }

  // MARK: - Composer Footer

  private var composerFooter: some View {
    VStack(spacing: 8) {
      if store.isReadOnlyDesktopRoom {
        readOnlyDesktopBar
      } else {
        if store.isExplicitlyForking {
          HStack(spacing: 8) {
            Circle().fill(ThinkTheme.chat).frame(width: 7, height: 7)
            Text((store.forkingFromSession?.title).map { "A copy of “\($0)”. Your next words start it." }
              ?? "A copy of this room. Your next words start it.")
              .lineLimit(2)
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(ThinkTheme.chat)
              .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button.wand("Cancel") { store.cancelDesktopFork() }
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(ThinkTheme.chat)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(ThinkTheme.chat.opacity(0.10), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }

        // Queued follow-ups tray
        if !store.queuedItems.isEmpty && store.activeRunId != nil {
          VStack(spacing: 6) {
            ForEach(store.queuedItems) { item in
              HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                  Text("QUEUED · AFTER TURN")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(ThinkTheme.code)
                  Text(item.words(size: 13))
                    .font(.system(size: 13))
                    .foregroundStyle(ThinkTheme.ink)
                    .lineLimit(2)
                }
                Spacer()
                Button.wand("Send now") {
                  Task { await store.promoteQueuedItem(item.id) }
                }
                .font(.system(size: 11.5, weight: .semibold))
                .buttonStyle(.bordered)
                .controlSize(.mini)

                Button.wand {
                  Task { await store.removeQueuedItem(item.id) }
                } label: {
                  Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(ThinkTheme.inkTertiary)
                    .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
              }
              .padding(.horizontal, 10)
              .padding(.vertical, 8)
              .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
              .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
            }
          }
        }

        // Live Voice Telemetry Bar
        if store.voice.state != .idle || store.voice.errorMessage != nil {
          voiceTelemetryBar
        }

        // His words are still in the box below, so what happened to them is said here.
        if let trouble = store.sendTrouble {
          TroubleBox(words: trouble) { await store.retrySend() }
        }

        // First-Tier Multi-Quote Deck (compact while browsing; auto-collapses when typing inline)
        QuoteDeckView(
          store: store,
          quotes: $store.stagedQuotes,
          isCollapsed: $store.isQuoteDeckCollapsed,
          forceCompactForKeyboard: composerFocus != nil,
          onOpenCompose: { target in
            composerFocus = nil
            store.openComposeSheet(focus: target)
          },
          onRemoveQuote: { id in store.removeQuote(id: id) },
          onClearAll: { store.clearAllQuotes() }
        )

        // Keep the draft and its controls together as the keyboard moves.
        VStack(alignment: .leading, spacing: 8) {
          if !store.pendingAttachments.isEmpty {
            pendingAttachmentsStrip
          }
          if let err = store.attachmentError {
            Text(err)
              .font(.caption.weight(.medium))
              .foregroundStyle(ThinkTheme.danger)
          }

          TangentEditor(store: store, focused: $composerFocus)

          DraftDetails(store: store)

          // Consistent 40pt non-shifting bottom button row
          HStack(spacing: 5) {
            // Single clean Attach menu button
            Menu {
              Button.wand {
                showPhotosPicker = true
              } label: {
                Label("Photo Library", systemImage: "photo.on.rectangle")
              }
              Button.wand {
                showCameraPicker = true
              } label: {
                Label("Take Photo", systemImage: "camera")
              }
              Button.wand {
                showFilePicker = true
              } label: {
                Label("Choose Files", systemImage: "folder")
              }
            } label: {
              Image(systemName: "paperclip")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(ThinkTheme.inkSecondary)
                .frame(width: 40, height: 40)
                .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
            }
            .accessibilityLabel("Attach photo or file")
            .simultaneousGesture(TapGesture().onEnded { WandTaps.shared.tap() })

            Button.wand {
              let target = composerFocus
              composerFocus = nil
              store.openComposeSheet(focus: target)
            } label: {
              Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(ThinkTheme.inkSecondary)
                .frame(width: 34, height: 40)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Expand full-screen composer")

            Menu {
              Button.wand("Spell Tray", systemImage: "tray") { store.showingTray = true }
              Button.wand("My Book", systemImage: "book") { store.showingBook = true }
              Divider()
              TapControls()
            } label: {
              Image(systemName: "book").frame(width: 34, height: 40).foregroundStyle(ThinkTheme.teal)
            }
            .accessibilityLabel("My Book, Spell Tray and taps")
            .simultaneousGesture(TapGesture().onEnded { WandTaps.shared.tap() })

            // Quiet muted Stop button tucked left ONLY while running (opens 2-step confirmation)
            if store.activeRunId != nil {
              Button.wand {
                store.showStopConfirmSheet = true
              } label: {
                HStack(spacing: 6) {
                  Text("Stop")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ThinkTheme.danger)
                }
                .padding(.horizontal, 12)
                .frame(height: 40)
                .background(ThinkTheme.danger.opacity(0.09), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.danger.opacity(0.25), lineWidth: 1))
              }
              .buttonStyle(.plain)
            }

            Spacer(minLength: 0)

            newestWords

            // Queue button (only while running)
            if store.activeRunId != nil {
              Button.wand {
                Task { await store.sendComposer(delivery: "queue") }
              } label: {
                Text("Queue")
                  .font(.system(size: 13.5, weight: .semibold))
                  .foregroundStyle(store.canSendComposer ? ThinkTheme.ink : ThinkTheme.inkTertiary)
                  .padding(.horizontal, 12)
                  .frame(height: 40)
                  .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                  .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
              }
              .buttonStyle(.plain)
              .disabled(!store.canSendComposer)
            }

            // Send stays PERMANENTLY anchored far-right (never turns into Stop!)
            Button.wand {
              Task { await store.sendComposer(delivery: "default") }
            } label: {
              Image(systemName: "wand.and.stars")
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(store.canSendComposer ? ThinkTheme.gold : ThinkTheme.inkTertiary)
                .frame(width: 40, height: 40)
                .background(
                  store.canSendComposer ? ThinkTheme.midnight : ThinkTheme.surfaceSubtle,
                  in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(!store.canSendComposer)
            .accessibilityLabel(store.activeRunId != nil ? "Steer mid-turn" : "Cast here")
          }
        }
        .padding(12)
        .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(ThinkTheme.borderStrong, lineWidth: 1))
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 8)
    .padding(.bottom, 10)
    .background(ThinkTheme.surface)
    .overlay(alignment: .top) { Divider().overlay(ThinkTheme.border) }
  }

  private var newestWords: some View {
    NewestWordsButton(shown: scrollController.showJumpToBottom && !store.messages.isEmpty) { scrollController.jumpToBottomAnimated() }
  }

  private var readOnlyDesktopBar: some View {
    VStack(spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        if store.currentRoomIsRunning {
          PulsingLiveDot(color: ThinkTheme.live, size: 8)
        } else {
          Circle().fill(ThinkTheme.chat).frame(width: 8, height: 8)
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(store.currentRoomIsRunning ? "Antigravity is working on this on your Mac." : "This room is in Antigravity on your Mac.")
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(ThinkTheme.ink)
          Text(hasDraftForACopy ? "You have a draft waiting for a copy of it." : "Reply there, or carry on here in a copy.")
            .font(.system(size: 12))
            .foregroundStyle(ThinkTheme.inkSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      HStack(spacing: 8) {
        Button.wand {
          store.beginExplicitDesktopFork()
        } label: {
          Text("Carry on in a copy")
            .font(.system(size: 14, weight: .semibold))
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .background(ThinkTheme.chatButtonBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .foregroundStyle(.white)
        }
        .buttonStyle(.plain)
        newestWords
      }
    }
    .padding(12)
    .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
  }

  private var hasDraftForACopy: Bool {
    guard let room = store.currentSession else { return false }
    return store.serverDrafts["fork:\(room.engine):\(room.id)"] != nil
  }

  private var voiceTelemetryBar: some View {
    HStack(spacing: 10) {
      if let err = store.voice.errorMessage {
        Image(systemName: "exclamationmark.triangle.fill")
          .foregroundStyle(ThinkTheme.danger)
        Text(err)
          .font(.system(size: 12.5, weight: .medium))
          .foregroundStyle(ThinkTheme.danger)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 4)
        Button.wand("Dismiss") { store.voice.errorMessage = nil }
          .font(.system(size: 12, weight: .semibold))
      } else {
        PulsingLiveDot(color: ThinkTheme.danger, size: 8)
        Text(store.dictationLabel)
          .font(.system(size: 12.5, weight: .semibold))
          .foregroundStyle(ThinkTheme.ink)
          .lineLimit(1)

        // Live audio level meter
        GeometryReader { geo in
          ZStack(alignment: .leading) {
            Capsule().fill(ThinkTheme.border)
            Capsule()
              .fill(ThinkTheme.danger)
              .frame(width: max(6, geo.size.width * store.voice.audioLevel))
              .animation(.linear(duration: 0.08), value: store.voice.audioLevel)
          }
        }
        .frame(width: 48, height: 6)

        Spacer(minLength: 4)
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

  private var pendingAttachmentsStrip: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(store.pendingAttachments) { att in
          ZStack(alignment: .topTrailing) {
            if att.isImage, let data = att.previewData, let uiImg = UIImage(data: data) {
              Image(uiImage: uiImg)
                .resizable()
                .scaledToFill()
                .frame(width: 60, height: 60)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .opacity(att.isUploading ? 0.55 : 1)
                .overlay {
                  if att.isUploading { ProgressView().controlSize(.small) }
                }
                .onTapGesture {
                  WandTaps.shared.tap()
                  composerFocus = nil
                  store.fullScreenImage = uiImg
                }
                .accessibilityLabel("Attached picture. Tap to see all of it.")
            } else if att.isImage {
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(ThinkTheme.surfaceSubtle)
                .frame(width: 60, height: 60)
                .overlay {
                  ProgressView().controlSize(.small)
                }
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
            } else {
              HStack(spacing: 5) {
                Image(systemName: "doc.fill")
                  .font(.caption)
                Text(att.name)
                  .font(.caption.weight(.medium))
                  .lineLimit(1)
              }
              .padding(.horizontal, 10)
              .frame(height: 36)
              .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
              .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
            }

            Button.wand {
              store.removePendingAttachment(id: att.id)
            } label: {
              Image(systemName: "xmark.circle.fill")
                .font(.system(size: 17))
                .foregroundStyle(.white, Color.black.opacity(0.75))
            }
            .offset(x: 4, y: -4)
          }
          .padding(.top, 4)
          .padding(.trailing, 4)
        }
      }
    }
  }
}

// MARK: - Isolated, Zero-Fight Reading Room Transcript

private struct RoomTranscriptView: View {
  let store: ThinkAppStore
  let scrollController: TranscriptScrollController
  let messages: [ChatMessage]
  let sessionKey: String
  let place: RoomPlace
  let emptyMode: ThinkMode
  let emptyFolderName: String
  let emptyEngineSubtitle: String

  var body: some View {
    ScrollView {
      Group {
        if messages.isEmpty {
          Group {
            if store.currentSession == nil {
              emptyRoomStage
            } else {
              WaitingRoom(store: store)
            }
          }
          .padding(.top, 72)
          .padding(.horizontal, 24)
        } else {
          // Non-lazy VStack prevents LazyVStack height-estimation jumps with variable-height UITextView rows
          VStack(alignment: .leading, spacing: 18) {
            ForEach(messages) { msg in
              MessageRowView(store: store, message: msg)
                .background { if msg.id == place.answer { AnswerTop(controller: scrollController) } }
            }
            Color.clear.frame(height: 10)
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 14)
          .environment(\.holdStill, HoldStill(place: scrollController) { scrollController.letGo() })
        }
      }
      .background(TranscriptScrollBridge(controller: scrollController))
    }
    .scrollDismissesKeyboard(.interactively)
    .onChange(of: place) { scrollController.go(to: place) }
  }

  private var emptyRoomStage: some View {
    let folderStyle = ThinkTheme.folderTagStyle(for: emptyFolderName)
    return VStack(spacing: 10) {
      HStack(spacing: 6) {
        Circle().fill(folderStyle.dot).frame(width: 7, height: 7)
        Text(emptyMode == .raw ? "RAW · \(emptyFolderName)" : emptyFolderName)
          .font(.system(size: 11.5, weight: .bold))
          .tracking(0.5)
          .foregroundStyle(folderStyle.fg)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(folderStyle.bg, in: Capsule())

      Text("Write a spell")
        .font(.system(.title, design: .serif, weight: .semibold))
        .foregroundStyle(ThinkTheme.ink)

      if !emptyEngineSubtitle.isEmpty {
        Text(emptyEngineSubtitle)
          .font(.subheadline)
          .foregroundStyle(ThinkTheme.inkSecondary)
      }

      Button.wand { store.showingBook = true } label: {
        Text("Tap a word to read it. Write **[[a word]]** to teach it.")
          .font(.subheadline).foregroundStyle(ThinkTheme.teal)
      }
      .padding(.top, 10)
      if !store.wand.tray.isEmpty {
        Button.wand("Use a held quote", systemImage: "tray") { store.showingTray = true }
          .buttonStyle(.bordered)
      }
    }
    .frame(maxWidth: .infinity)
  }
}

/// Manages bottom-pinning directly against SwiftUI's backing UIScrollView so:
/// 1. User thumb interaction (`isTracking`/`isDragging`/`isDecelerating`) ALWAYS wins immediately.
/// 2. Scrolling up unpins cleanly and streaming/polls NEVER yank the scroll position back.
/// 3. Sending a message or tapping ↓ reaches the exact pixel bottom cleanly.
/// 4. A room opens at the first words of an answer longer than the screen, and stays there until he moves.
@MainActor
@Observable
private final class TranscriptScrollController {
  var isPinnedToBottom = true
  var showJumpToBottom = false

  @ObservationIgnored private weak var scrollView: UIScrollView?
  @ObservationIgnored private var kvoObserver: ScrollViewKVOObserver?
  @ObservationIgnored private var isProgrammaticAdjust = false
  @ObservationIgnored private var settlingUntil: Date?
  @ObservationIgnored private var pendingScrollOnAttach = false
  @ObservationIgnored private var lastContentHeight: CGFloat = 0
  @ObservationIgnored private var lastBoundsHeight: CGFloat = 0
  @ObservationIgnored private weak var answerTop: UIView?
  @ObservationIgnored private var isLanding = false

  func go(to place: RoomPlace) {
    if place.ifAtEnd, !isPinnedToBottom { return }
    requestScrollToBottom(animated: false, settleWindow: 0.85)
    isLanding = place.answer != nil
  }

  /// The row that answer is in, once it is drawn. A long room can take a while.
  func found(answer: UIView) {
    answerTop = answer
    guard isLanding else { return }
    settlingUntil = Date().addingTimeInterval(0.85)
    DispatchQueue.main.async { [weak self] in self?.snapToBottomIfAllowed(animated: false) }
  }

  func letGo() {
    isPinnedToBottom = false
    isLanding = false
  }

  func attach(to candidate: UIScrollView) {
    if scrollView === candidate { return }
    detach()
    scrollView = candidate

    kvoObserver = ScrollViewKVOObserver(
      scrollView: candidate,
      onOffsetChange: { [weak self] in self?.handleOffsetChange() },
      onGeometryChange: { [weak self] in self?.handleGeometryChange() }
    )

    lastContentHeight = candidate.contentSize.height
    lastBoundsHeight = candidate.bounds.height
    if pendingScrollOnAttach || isPinnedToBottom {
      pendingScrollOnAttach = false
      snapToBottomIfAllowed(animated: false)
    }
    refreshJumpButton()
  }

  func detach() {
    kvoObserver?.invalidate()
    kvoObserver = nil
    scrollView = nil
  }

  private func requestScrollToBottom(animated: Bool, settleWindow: TimeInterval) {
    isPinnedToBottom = true
    isLanding = false
    showJumpToBottom = false
    settlingUntil = Date().addingTimeInterval(settleWindow)
    guard scrollView != nil else {
      pendingScrollOnAttach = true
      return
    }
    DispatchQueue.main.async { [weak self] in
      self?.snapToBottomIfAllowed(animated: animated)
    }
  }

  func jumpToBottomAnimated() {
    isPinnedToBottom = true
    isLanding = false
    showJumpToBottom = false
    settlingUntil = Date().addingTimeInterval(0.45)
    snapToBottomIfAllowed(animated: true)
  }

  private func isUserInteracting(_ sv: UIScrollView) -> Bool {
    if sv.isTracking || sv.isDragging || sv.isDecelerating { return true }
    let panState = sv.panGestureRecognizer.state
    return panState == .began || panState == .changed
  }

  private func bottomOffsetY(for sv: UIScrollView) -> CGFloat {
    let minOffset = -sv.adjustedContentInset.top
    let contentBottom = sv.contentSize.height + sv.adjustedContentInset.bottom
    return max(minOffset, contentBottom - sv.bounds.height)
  }

  /// The end, or the first words of an answer longer than the screen.
  private func restingOffsetY(for sv: UIScrollView) -> CGFloat {
    let bottom = bottomOffsetY(for: sv)
    guard isLanding, let answerTop, answerTop.isDescendant(of: sv) else { return bottom }
    let top = answerTop.convert(CGPoint.zero, to: sv).y - sv.adjustedContentInset.top - 14
    if isPinnedToBottom != (top >= bottom) { isPinnedToBottom = top >= bottom }
    return min(top, bottom)
  }

  private func distanceFromBottom(for sv: UIScrollView) -> CGFloat {
    bottomOffsetY(for: sv) - sv.contentOffset.y
  }

  private func handleOffsetChange() {
    guard !isProgrammaticAdjust, let sv = scrollView else { return }
    // The keyboard or a growing box resizes the room. SwiftUI says so only here, by putting it back where it was.
    if abs(sv.bounds.height - lastBoundsHeight) > 0.5 { return handleGeometryChange() }
    let dist = distanceFromBottom(for: sv)

    if isUserInteracting(sv) {
      // User's thumb ALWAYS wins immediately
      settlingUntil = nil
      isLanding = false
      if dist > 48 {
        if isPinnedToBottom { isPinnedToBottom = false }
      } else if dist <= 28 {
        if !isPinnedToBottom { isPinnedToBottom = true }
      }
    }
    refreshJumpButton()
  }

  private func handleGeometryChange() {
    guard let sv = scrollView else { return }
    let newHeight = sv.contentSize.height
    let grew = newHeight > lastContentHeight + 0.5
    let shrank = newHeight < lastContentHeight - 0.5
    lastContentHeight = newHeight

    let newBoundsHeight = sv.bounds.height
    let boundsChanged = abs(newBoundsHeight - lastBoundsHeight) > 0.5
    lastBoundsHeight = newBoundsHeight

    if isUserInteracting(sv) {
      settlingUntil = nil
      isLanding = false
      refreshJumpButton()
      return
    }

    // Something he opened is closed again and the end is in view, so follow the words as before.
    if !isPinnedToBottom && !isLanding && shrank && distanceFromBottom(for: sv) <= 28 { isPinnedToBottom = true }

    let inSettleWindow = settlingUntil.map { Date() < $0 } ?? false
    // All of the answer fits, so from here on the room follows its end.
    if isLanding && isPinnedToBottom && !inSettleWindow { isLanding = false }
    if (isPinnedToBottom || isLanding) && (grew || shrank || boundsChanged || inSettleWindow) {
      snapToBottomIfAllowed(animated: false)
      // The rows take their new places just after the room takes its new height.
      if isLanding { DispatchQueue.main.async { [weak self] in self?.snapToBottomIfAllowed(animated: false) } }
    }
    refreshJumpButton()
  }

  private func snapToBottomIfAllowed(animated: Bool) {
    guard let sv = scrollView else { return }
    guard !isUserInteracting(sv) else { return }
    let targetY = restingOffsetY(for: sv)
    guard abs(sv.contentOffset.y - targetY) > 0.5 else {
      refreshJumpButton()
      return
    }
    isProgrammaticAdjust = true
    if animated {
      sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: targetY), animated: true)
    } else {
      sv.contentOffset = CGPoint(x: sv.contentOffset.x, y: targetY)
    }
    isProgrammaticAdjust = false
    refreshJumpButton()
  }

  private func refreshJumpButton() {
    guard let sv = scrollView else {
      if showJumpToBottom { showJumpToBottom = false }
      return
    }
    let scrollable = (sv.contentSize.height + sv.adjustedContentInset.top + sv.adjustedContentInset.bottom) - sv.bounds.height
    let dist = distanceFromBottom(for: sv)
    let next = !isPinnedToBottom && scrollable > 80 && dist > 64
    if showJumpToBottom != next {
      showJumpToBottom = next
    }
  }
}

/// Strictly nonisolated ObjC KVO observer for UIScrollView's contentOffset, contentSize, and bounds.
/// Avoids Swift 6 main-actor key path restrictions and guarantees safe MainActor delivery.
private final class ScrollViewKVOObserver: NSObject, @unchecked Sendable {
  private weak var scrollView: UIScrollView?
  private let onOffsetChange: @MainActor @Sendable () -> Void
  private let onGeometryChange: @MainActor @Sendable () -> Void
  private var isObserving = false

  init(
    scrollView: UIScrollView,
    onOffsetChange: @escaping @MainActor @Sendable () -> Void,
    onGeometryChange: @escaping @MainActor @Sendable () -> Void
  ) {
    self.scrollView = scrollView
    self.onOffsetChange = onOffsetChange
    self.onGeometryChange = onGeometryChange
    super.init()
    scrollView.addObserver(self, forKeyPath: "contentOffset", options: [.new], context: nil)
    scrollView.addObserver(self, forKeyPath: "contentSize", options: [.new], context: nil)
    scrollView.addObserver(self, forKeyPath: "bounds", options: [.new], context: nil)
    isObserving = true
  }

  func invalidate() {
    guard isObserving, let sv = scrollView else { return }
    isObserving = false
    sv.removeObserver(self, forKeyPath: "contentOffset")
    sv.removeObserver(self, forKeyPath: "contentSize")
    sv.removeObserver(self, forKeyPath: "bounds")
    scrollView = nil
  }

  deinit {
    invalidate()
  }

  override func observeValue(
    forKeyPath keyPath: String?,
    of object: Any?,
    change: [NSKeyValueChangeKey: Any]?,
    context: UnsafeMutableRawPointer?
  ) {
    let handler: (@MainActor @Sendable () -> Void)?
    switch keyPath {
    case "contentOffset":
      handler = onOffsetChange
    case "contentSize", "bounds":
      handler = onGeometryChange
    default:
      handler = nil
    }
    guard let handler else { return }
    if Thread.isMainThread {
      MainActor.assumeIsolated { handler() }
    } else {
      Task { @MainActor in handler() }
    }
  }
}

/// Marks where an answer begins, for a room that opens there.
private struct AnswerTop: UIViewRepresentable {
  let controller: TranscriptScrollController

  func makeUIView(context: Context) -> Mark {
    let mark = Mark()
    mark.isUserInteractionEnabled = false
    mark.controller = controller
    return mark
  }

  func updateUIView(_ mark: Mark, context: Context) {}

  final class Mark: UIView {
    weak var controller: TranscriptScrollController?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      if window != nil { controller?.found(answer: self) }
    }
  }
}

private struct TranscriptScrollBridge: UIViewRepresentable {
  let controller: TranscriptScrollController

  func makeUIView(context: Context) -> ScrollFinderView {
    let view = ScrollFinderView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.onFoundScrollView = { [weak controller] sv in
      controller?.attach(to: sv)
    }
    return view
  }

  func updateUIView(_ uiView: ScrollFinderView, context: Context) {
    uiView.onFoundScrollView = { [weak controller] sv in
      controller?.attach(to: sv)
    }
    uiView.locateScrollViewIfNeeded()
  }

  static func dismantleUIView(_ uiView: ScrollFinderView, coordinator: ()) {
    uiView.onFoundScrollView = nil
  }

  final class ScrollFinderView: UIView {
    var onFoundScrollView: ((UIScrollView) -> Void)?
    private weak var attachedScrollView: UIScrollView?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      locateScrollViewIfNeeded()
    }

    override func didMoveToSuperview() {
      super.didMoveToSuperview()
      locateScrollViewIfNeeded()
    }

    func locateScrollViewIfNeeded() {
      guard window != nil else { return }
      if let found = findTargetScrollView(), found !== attachedScrollView {
        attachedScrollView = found
        onFoundScrollView?(found)
      }
    }

    private func findTargetScrollView() -> UIScrollView? {
      var cur: UIView? = superview
      while let view = cur {
        if let sv = view as? UIScrollView, !(sv is UITextView) {
          return sv
        }
        cur = view.superview
      }
      return nil
    }
  }
}
