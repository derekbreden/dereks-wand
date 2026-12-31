import SwiftUI
import ThinkCore

// MARK: - Room Settings Sheet

struct RoomSettingsSheet: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List {
        Section {
          Button.wand {
            dismiss()
            store.folderSheetResetsRoom = false
            store.showFolderSheet = true
          } label: {
            let folderName = store.selectedFolder?.shortName ?? "Developer"
            let style = ThinkTheme.folderTagStyle(for: folderName)
            HStack {
              Circle()
                .fill(style.dot)
                .frame(width: 8, height: 8)
              Text(folderName)
                .font(.body.weight(.medium))
                .foregroundStyle(ThinkTheme.ink)
              Spacer()
              Text("Change")
                .font(.subheadline)
                .foregroundStyle(ThinkTheme.inkSecondary)
              Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(ThinkTheme.inkTertiary)
            }
          }
        } header: {
          Text("Starting Folder")
        } footer: {
          Text("Gives the agent your starting context — not a fence.")
        }

        let harnessEngines = store.engines.filter { $0.id != "raw" }
        if !harnessEngines.isEmpty {
          Section("Engine") {
            ForEach(harnessEngines) { eng in
              let isSelected = store.mode != .raw && store.selectedEngine?.id == eng.id
              Button.wand {
                Task { await store.pickEngine(eng.id) }
              } label: {
                HStack {
                  Circle()
                    .fill(eng.ok ? ThinkTheme.live : ThinkTheme.code)
                    .frame(width: 8, height: 8)
                  VStack(alignment: .leading, spacing: 2) {
                    Text(eng.label ?? eng.shortLabel)
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ThinkTheme.ink)
                    Text(eng.shortAuthBadge)
                      .font(.caption)
                      .foregroundStyle(ThinkTheme.inkSecondary)
                  }
                  Spacer()
                  if isSelected {
                    Image(systemName: "checkmark")
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ThinkTheme.chat)
                  }
                }
              }
            }
          }
        }

        if let models = store.selectedEngine?.models, !models.isEmpty {
          Section("Model") {
            ForEach(models) { model in
              let isSelected = store.selectedModel?.id == model.id
              Button.wand {
                Task { await store.pickModel(model.id) }
              } label: {
                HStack {
                  Text(model.label ?? model.id)
                    .foregroundStyle(ThinkTheme.ink)
                  Spacer()
                  if isSelected {
                    Image(systemName: "checkmark")
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ThinkTheme.chat)
                  }
                }
              }
            }
          }
        }

        if let efforts = store.selectedModel?.efforts, !efforts.isEmpty {
          Section("Thinking Effort") {
            Picker("Effort", selection: Binding(
              get: { store.selectedEffort ?? store.selectedModel?.resolvedDefaultEffort ?? efforts.first ?? "max" },
              set: { ef in Task { await store.pickEffort(ef) } }
            )) {
              ForEach(efforts, id: \.self) { ef in
                Text(ef.capitalized).tag(ef)
              }
            }
            .pickerStyle(.segmented)
          }
        }

        if store.engines.contains(where: { $0.id == "raw" }) {
          Section("Experimental") {
            Toggle(isOn: Binding(
              get: { store.mode == .raw },
              set: { _ in Task { await store.pickEngine("raw") } }
            )) {
              VStack(alignment: .leading, spacing: 2) {
                Text("Direct Raw API")
                  .foregroundStyle(ThinkTheme.ink)
                Text("No IDE prompt wrapper")
                  .font(.caption)
                  .foregroundStyle(ThinkTheme.inkSecondary)
              }
            }
            if store.mode == .raw {
              Toggle("Read folder & transcripts", isOn: $store.rawOptions.includeContext)
                .onChange(of: store.rawOptions.includeContext) { Task { await store.persistGlobalPrefs() } }
              Toggle("3-way parallel", isOn: $store.rawOptions.parallel)
                .onChange(of: store.rawOptions.parallel) { Task { await store.persistGlobalPrefs() } }
            }
          }
        }

        Section("Mac Studio & Security") {
          Button.wand {
            dismiss()
            store.showCarTripSheet = true
          } label: {
            HStack {
              Image(systemName: "laptopcomputer")
                .foregroundStyle(store.carTrip?.active == true ? ThinkTheme.live : ThinkTheme.inkSecondary)
              VStack(alignment: .leading, spacing: 2) {
                Text("Mac & Car Trip Mode")
                  .foregroundStyle(ThinkTheme.ink)
                if let t = store.carTrip?.telemetry, let pct = t.batteryPercent {
                  Text("\(pct)%\(t.externalConnected == true ? " ⚡" : "") · \(t.lidClosed == true ? "Lid shut" : "Lid open")")
                    .font(.caption)
                    .foregroundStyle(ThinkTheme.inkSecondary)
                }
              }
              Spacer()
              Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(ThinkTheme.inkTertiary)
            }
          }

          Button.wand {
            dismiss()
            store.showDevicesSheet = true
          } label: {
            HStack {
              Image(systemName: "iphone.and.arrow.forward")
                .foregroundStyle(ThinkTheme.inkSecondary)
              Text("Paired Devices")
                .foregroundStyle(ThinkTheme.ink)
              Spacer()
              Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(ThinkTheme.inkTertiary)
            }
          }
        }
      }
      .navigationTitle("New Room Setup")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button.wand("Done") { dismiss() }
        }
      }
    }
  }
}

// MARK: - Folder Picker Sheet

struct FolderPickerSheet: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""

  private var filtered: [FolderItem] {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return store.folders }
    return store.folders.filter {
      $0.name.lowercased().contains(q) || $0.displayName.lowercased().contains(q)
    }
  }

  var body: some View {
    NavigationStack {
      List(filtered) { folder in
        let isSelected = store.selectedFolder?.name == folder.name
        let style = ThinkTheme.folderTagStyle(for: folder.shortName)
        Button.wand {
          dismiss()
          Task { await store.pickStartingFolder(folder) }
        } label: {
          HStack(spacing: 10) {
            Circle()
              .fill(style.dot)
              .frame(width: 8.5, height: 8.5)
            Text(folder.shortName)
              .font(.body.weight(isSelected ? .semibold : .regular))
              .foregroundStyle(ThinkTheme.ink)
            Spacer()
            if isSelected {
              Image(systemName: "checkmark")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ThinkTheme.chat)
            }
          }
        }
      }
      .searchable(text: $query.withTaps, prompt: "Filter ~/Developer folders…")
      .navigationTitle("Starting Folder")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button.wand("Cancel") { dismiss() }
        }
      }
    }
  }
}

// MARK: - Archived Rooms Sheet

struct ArchivedRoomsSheet: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss
  @State private var restoringKey: String?

  var body: some View {
    NavigationStack {
      Group {
        if store.archivedRooms.isEmpty {
          ContentUnavailableView(
            "No Archived Rooms",
            systemImage: "archivebox",
            description: Text("Swipe left on any room card on the Desk to archive it.")
          )
        } else {
          List(store.archivedRooms, id: \.compositeKey) { item in
            HStack(spacing: 12) {
              VStack(alignment: .leading, spacing: 4) {
                Text(item.title.isEmpty ? "Session \(item.id.prefix(8))" : item.title)
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(ThinkTheme.ink)
                  .lineLimit(2)
                HStack(spacing: 6) {
                  if !item.cwd.isEmpty {
                    let repo = store.folderShortName(for: item.cwd)
                    let style = ThinkTheme.folderTagStyle(for: repo)
                    HStack(spacing: 4) {
                      Circle().fill(style.dot).frame(width: 5.5, height: 5.5)
                      Text(repo)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(style.fg)
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(style.bg, in: RoundedRectangle(cornerRadius: 5))
                  }
                  Text(store.shortEngineLabel(item.engine))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(ThinkTheme.inkSecondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(ThinkTheme.surfaceSubtle, in: RoundedRectangle(cornerRadius: 5))
                  let rel = RelativeTimeFormatter.format(item.archivedAt)
                  if !rel.isEmpty {
                    Text("Archived \(rel)")
                      .font(.caption2)
                      .foregroundStyle(ThinkTheme.inkTertiary)
                  }
                }
              }
              Spacer()
              Button.wand(restoringKey == item.compositeKey ? "…" : "Restore") {
                restoringKey = item.compositeKey
                Task {
                  await store.restoreArchivedRoom(engine: item.engine, id: item.id)
                  restoringKey = nil
                }
              }
              .buttonStyle(.bordered)
              .controlSize(.small)
              .disabled(restoringKey == item.compositeKey)
            }
            .padding(.vertical, 2)
          }
        }
      }
      .navigationTitle("Archived Rooms")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button.wand("Done") { dismiss() }
        }
      }
      .task { await store.loadArchivedRooms() }
    }
  }
}

// MARK: - Car Trip Sheet

struct CarTripSheet: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss
  @State private var selectedHours: Double = 12
  @State private var selectedFloor: Int = 25
  @State private var sleepOnLidClose: Bool = true

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 16) {
          if let ct = store.carTrip {
            VStack(alignment: .leading, spacing: 12) {
              HStack {
                HStack(spacing: 6) {
                  if ct.active { PulsingLiveDot(color: ThinkTheme.live, size: 8) }
                  Text(ct.active ? "Car Trip Mode ON" : "Car Trip Mode OFF")
                    .font(.headline)
                    .foregroundStyle(ThinkTheme.ink)
                }
                Spacer()
                Text(ct.active ? ct.formattedRemaining : "Normal sleep")
                  .font(.subheadline.weight(.semibold).monospacedDigit())
                  .foregroundStyle(ct.active ? ThinkTheme.live : ThinkTheme.inkSecondary)
              }

              Text(
                ct.active
                  ? "Your Mac stays awake with the lid shut. Sleep auto-restores if battery runs low, heat rises, or the timer ends."
                  : "Keep your Mac reachable with the lid shut, with automatic screen-off plus battery, thermal, and timer fail-safes."
              )
              .font(.footnote)
              .foregroundStyle(ThinkTheme.inkSecondary)

              HStack(spacing: 10) {
                if ct.active {
                  Button.wand {
                    Task { await store.disableCarTrip() }
                  } label: {
                    Text(store.carTripBusy ? "Updating…" : "Turn Off")
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ThinkTheme.surface)
                      .frame(maxWidth: .infinity)
                      .frame(height: 44)
                      .background(ThinkTheme.ink, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                  }
                  .buttonStyle(.plain)
                  .disabled(store.carTripBusy)
                  .opacity(store.carTripBusy ? 0.55 : 1)

                  Button.wand {
                    Task { await store.sleepMacDisplay() }
                  } label: {
                    Text("Sleep Screen")
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ThinkTheme.ink)
                      .padding(.horizontal, 16)
                      .frame(height: 44)
                      .background(ThinkTheme.surfaceSubtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                      .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                          .stroke(ThinkTheme.borderStrong, lineWidth: 1)
                      )
                  }
                  .buttonStyle(.plain)
                  .disabled(store.carTripBusy)
                  .opacity(store.carTripBusy ? 0.55 : 1)
                } else {
                  Button.wand {
                    Task {
                      await store.enableCarTrip(
                        hours: selectedHours,
                        floor: selectedFloor,
                        sleepDisplayOnLidClose: sleepOnLidClose
                      )
                    }
                  } label: {
                    Text(store.carTripBusy ? "Enabling…" : "Enable Car Trip Mode")
                      .font(.subheadline.weight(.semibold))
                      .foregroundStyle(ct.helperInstalled ? .white : ThinkTheme.inkSecondary)
                      .frame(maxWidth: .infinity)
                      .frame(height: 44)
                      .background(ct.helperInstalled ? ThinkTheme.liveButtonBg : ThinkTheme.surfaceSubtle,
                                  in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                  }
                  .buttonStyle(.plain)
                  .disabled(store.carTripBusy || !ct.helperInstalled)
                  .opacity(store.carTripBusy ? 0.55 : 1)
                }
              }
              if !ct.active, !ct.helperInstalled {
                Text("Your Mac needs a one-time setup first. The Wand on your Mac shows the command under Mac & Car Trip.")
                  .font(.footnote)
                  .foregroundStyle(ThinkTheme.inkSecondary)
              }
            }
            .padding(16)
            .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(ct.active ? ThinkTheme.live.opacity(0.4) : ThinkTheme.border, lineWidth: 1)
            )

            if let err = store.carTripError, !err.isEmpty {
              Text(err)
                .font(.footnote.weight(.medium))
                .foregroundStyle(ThinkTheme.danger)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(ThinkTheme.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
            }

            if let t = ct.telemetry {
              LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                statCard(
                  label: "Power",
                  value: t.batteryPercent.map { "\($0)%\(t.externalConnected == true ? " ⚡" : "")" } ?? "—",
                  sub: t.externalConnected == true ? "Plugged in" : "On battery"
                )
                statCard(
                  label: "Lid",
                  value: t.lidClosed == true ? "Shut" : (t.lidClosed == false ? "Open" : "—"),
                  sub: t.sleepDisabled == true ? "Staying awake" : "Normal sleep"
                )
                statCard(
                  label: "Thermal",
                  value: t.thermal?.label ?? "Cool",
                  sub: t.systemPowerWatts.map { String(format: "%.1fW draw", $0) } ?? "Mac"
                )
                statCard(
                  label: "Display",
                  value: t.displayAwake == false ? "Off" : (t.displayAwake == true ? "Awake" : "—"),
                  sub: t.displayAwake == false ? "Backlight off" : "Auto-off on lid"
                )
              }
            }

            VStack(alignment: .leading, spacing: 14) {
              VStack(alignment: .leading, spacing: 6) {
                Text("Auto-off timer")
                  .font(.subheadline.weight(.semibold))
                Picker("Duration", selection: $selectedHours) {
                  ForEach([2.0, 6.0, 12.0, 24.0], id: \.self) { h in
                    Text("\(Int(h))h").tag(h)
                  }
                }
                .pickerStyle(.segmented)
              }

              VStack(alignment: .leading, spacing: 6) {
                Text("Unplugged battery floor")
                  .font(.subheadline.weight(.semibold))
                Picker("Floor", selection: $selectedFloor) {
                  ForEach([20, 25, 35], id: \.self) { f in
                    Text("\(f)%").tag(f)
                  }
                }
                .pickerStyle(.segmented)
              }

              Toggle("Power down internal screen when lid shuts", isOn: $sleepOnLidClose)
                .font(.subheadline)
            }
            .padding(16)
            .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
          } else {
            ProgressView("Reading Mac telemetry…")
              .padding(.top, 48)
          }
        }
        .padding(16)
      }
      .background(ThinkTheme.canvas.ignoresSafeArea())
      .navigationTitle("Mac & Car Trip")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button.wand("Done") { dismiss() }
        }
      }
      .task {
        await store.refreshCarTrip(silent: false)
        if let ct = store.carTrip {
          selectedHours = ct.durationHours
          selectedFloor = ct.batteryFloor
          sleepOnLidClose = ct.sleepDisplayOnLidClose
        }
      }
    }
  }

  private func statCard(label: String, value: String, sub: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(label.uppercased())
        .font(.system(size: 10.5, weight: .bold))
        .foregroundStyle(ThinkTheme.inkTertiary)
      Text(value)
        .font(.title3.weight(.bold).monospacedDigit())
        .foregroundStyle(ThinkTheme.ink)
      Text(sub)
        .font(.caption)
        .foregroundStyle(ThinkTheme.inkSecondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
  }
}

// MARK: - Paired Devices Sheet

struct DevicesSheet: View {
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List {
        Section {
          TapControls()
        } header: {
          Text("Taps")
        } footer: {
          Text("Turn off Include typing if you prefer the keyboard’s own feedback.")
        }
        Section("Private history") { AttentionControls() }
        Section("Paired Devices") {
          if store.pairedDevices.isEmpty {
            Text("No paired devices found.")
              .foregroundStyle(ThinkTheme.inkSecondary)
          } else {
            ForEach(store.pairedDevices) { dev in
              let isCurrent = dev.id == store.currentDeviceId
              HStack {
                VStack(alignment: .leading, spacing: 2) {
                  Text(dev.name + (isCurrent ? " (this iPhone)" : ""))
                    .font(.subheadline.weight(.semibold))
                  let rel = RelativeTimeFormatter.format(dev.lastSeenAt ?? dev.createdAt)
                  Text(rel.isEmpty ? "Paired" : "Active \(rel)")
                    .font(.caption)
                    .foregroundStyle(ThinkTheme.inkSecondary)
                }
                Spacer()
                Button.wand("Revoke", role: .destructive) {
                  Task { await store.revokeDevice(id: dev.id) }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
              }
            }
          }
        }

        Section {
          Button.wand("Sign Out This iPhone", role: .destructive) {
            dismiss()
            store.signOut()
          }
        }
      }
      .navigationTitle("Devices")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button.wand("Done") { dismiss() }
        }
      }
      .task { await store.loadDevices() }
    }
  }
}

// MARK: - Deliberate 2-Step Stop Confirmation Sheet (Zero Muscle-Memory Traps!)

struct StopConfirmSheet: View {
  let onConfirmStop: () -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var armed = false
  @State private var disarmTask: Task<Void, Never>?

  var body: some View {
    VStack(spacing: 16) {
      Text("Stop running agent?")
        .font(.headline)
        .foregroundStyle(ThinkTheme.ink)
        .padding(.top, 8)

      Text("This cancels the in-flight turn immediately. If you only want to redirect it, close this and send a message mid-turn instead.")
        .font(.subheadline)
        .foregroundStyle(ThinkTheme.inkSecondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 8)

      VStack(spacing: 10) {
        Button.wand {
          dismiss()
        } label: {
          Text("Keep Running")
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity)
            .frame(height: 48)
            .background(ThinkTheme.chatButtonBg, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .foregroundStyle(.white)
        }

        Button {
          if !armed {
            WandTaps.shared.tap { ThinkHaptics.warning() }
            withAnimation(.snappy) { armed = true }
            disarmTask?.cancel()
            disarmTask = Task {
              try? await Task.sleep(for: .seconds(4))
              if !Task.isCancelled {
                withAnimation(.snappy) { armed = false }
              }
            }
          } else {
            WandTaps.shared.tap()
            disarmTask?.cancel()
            dismiss()
            onConfirmStop()
          }
        } label: {
          Text(armed ? "Tap again to confirm stop" : "Stop Agent")
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity)
            .frame(height: 46)
            .background(
              armed ? ThinkTheme.danger : ThinkTheme.surfaceSubtle,
              in: RoundedRectangle(cornerRadius: 13, style: .continuous)
            )
            .foregroundStyle(armed ? .white : ThinkTheme.inkSecondary)
        }
      }
    }
    .padding(20)
    .presentationDetents([.height(270)])
    .presentationDragIndicator(.visible)
  }
}

// MARK: - First-Tier Rename Room Sheet

struct RenameRoomSheet: View {
  let target: RenameTarget
  @Bindable var store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss

  @State private var draftTitle: String
  @State private var hasEdited = false
  @FocusState private var isFieldFocused: Bool

  init(target: RenameTarget, store: ThinkAppStore) {
    self.target = target
    self.store = store
    _draftTitle = State(initialValue: target.currentTitle)
  }

  private var trimmedTitle: String {
    draftTitle
      .replacingOccurrences(of: #" *[\r\n\t]+ *"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var isRecordingForRename: Bool {
    store.voice.target == .renameRoom && store.voice.state != .idle
  }

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 8) {
          HStack(spacing: 6) {
            TextField("Give this room a name…", text: $draftTitle.withTaps)
              .font(.system(size: 16.5, weight: .medium))
              .foregroundStyle(ThinkTheme.ink)
              .focused($isFieldFocused)
              .submitLabel(.done)
              .autocorrectionDisabled()
              .textInputAutocapitalization(.never)
              .onSubmit { saveAndDismiss() }
              .onChange(of: draftTitle) { _, next in
                if next != target.currentTitle {
                  hasEdited = true
                }
              }

            if !draftTitle.isEmpty {
              Button.wand {
                draftTitle = ""
                hasEdited = true
                isFieldFocused = true
              } label: {
                Image(systemName: "xmark.circle.fill")
                  .font(.system(size: 16))
                  .foregroundStyle(ThinkTheme.inkTertiary)
              }
              .buttonStyle(.plain)
              .accessibilityLabel("Clear name")
            }
          }
          .padding(.horizontal, 13)
          .frame(height: 46)
          .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .stroke(isRecordingForRename ? ThinkTheme.danger : ThinkTheme.border, lineWidth: isRecordingForRename ? 1.5 : 1)
          )

          Button {
            WandTaps.shared.tap(silent: true)
            if isRecordingForRename {
              store.voice.stop()
            } else {
              // Replacing an untouched auto-generated prompt feels effortless when dictating a clean name
              let prefix = hasEdited ? draftTitle : ""
              hasEdited = true
              isFieldFocused = false
              store.toggleRenameVoiceDictation(prefix: prefix) { updated in
                draftTitle = updated
              }
            }
          } label: {
            Group {
              if isRecordingForRename {
                Image(systemName: "stop.fill")
                  .font(.system(size: 14, weight: .bold))
                  .foregroundStyle(.white)
              } else {
                Image(systemName: "mic.fill")
                  .font(.system(size: 15, weight: .semibold))
                  .foregroundStyle(ThinkTheme.ink)
              }
            }
            .frame(width: 46, height: 46)
            .background(
              isRecordingForRename ? ThinkTheme.danger : ThinkTheme.surfaceSubtle,
              in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(isRecordingForRename ? ThinkTheme.danger : ThinkTheme.border, lineWidth: 1)
            )
          }
          .buttonStyle(.plain)
          .accessibilityLabel(isRecordingForRename ? "Stop dictating name" : "Dictate room name")
        }

        if isRecordingForRename {
          HStack(spacing: 6) {
            PulsingLiveDot(color: ThinkTheme.danger, size: 7)
            Text(store.voice.state == .finalizing ? "Finishing transcript…" : "Listening — speak the room name, tap stop when done")
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(ThinkTheme.danger)
              .lineLimit(1)
          }
        } else if !target.subtitle.isEmpty {
          Text(target.subtitle)
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(ThinkTheme.inkSecondary)
            .lineLimit(1)
        }

        Button.wand {
          saveAndDismiss()
        } label: {
          Text("Save Name")
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity)
            .frame(height: 46)
            .background(ThinkTheme.ink, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .foregroundStyle(ThinkTheme.surface)
            .opacity(trimmedTitle.isEmpty ? 0.35 : 1)
        }
        .buttonStyle(.plain)
        .disabled(trimmedTitle.isEmpty)

        Button.wand {
          if isRecordingForRename { store.voice.cancel() }
          dismiss()
          store.archiveFromRenameTarget(target)
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "archivebox")
              .font(.system(size: 12.5, weight: .medium))
            Text("Archive Room")
              .font(.system(size: 13.5, weight: .medium))
          }
          .foregroundStyle(ThinkTheme.inkSecondary)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 4)
        }
        .buttonStyle(.plain)

        Spacer(minLength: 0)
      }
      .padding(.horizontal, 18)
      .padding(.top, 8)
      .navigationTitle("Rename Room")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button.wand("Cancel") {
            if isRecordingForRename { store.voice.cancel() }
            dismiss()
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button.wand("Save") {
            saveAndDismiss()
          }
          .fontWeight(.semibold)
          .disabled(trimmedTitle.isEmpty)
        }
      }
    }
    .presentationDetents([.height(265)])
    .presentationDragIndicator(.visible)
    .onAppear {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
        isFieldFocused = true
      }
    }
    .onDisappear {
      if store.voice.target == .renameRoom && store.voice.state != .idle {
        store.voice.cancel()
      }
    }
  }

  private func saveAndDismiss() {
    let clean = trimmedTitle
    guard !clean.isEmpty else { return }
    if isRecordingForRename { store.voice.cancel() }
    dismiss()
    Task {
      await store.renameSession(engine: target.engine, sessionId: target.sessionId, newTitle: clean)
    }
  }
}
