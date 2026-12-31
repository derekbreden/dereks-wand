import ActivityKit
import SwiftUI
import WidgetKit

struct ThinkLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ThinkRunActivityAttributes.self) { context in
      lockScreenBanner(context: context)
        .widgetURL(deepLinkURL(for: context.attributes))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 6) {
            ZStack {
              RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(Color.white.opacity(0.14))
                .frame(width: 24, height: 24)
              Image(systemName: "wand.and.stars")
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(.white)
            }
            Circle()
              .fill(context.state.isRunning ? Color(red: 0.29, green: 0.87, blue: 0.63) : Color.secondary)
              .frame(width: 7, height: 7)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          HStack(spacing: 4) {
            Text(context.attributes.repoName)
              .font(.system(size: 11, weight: .semibold, design: .monospaced))
              .foregroundStyle(.white.opacity(0.85))
            Text("·")
              .foregroundStyle(.white.opacity(0.45))
            Text(context.attributes.engineLabel)
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(.white.opacity(0.75))
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 5) {
            Text(context.attributes.roomTitle)
              .font(.system(size: 14, weight: .semibold))
              .foregroundStyle(.white)
              .lineLimit(1)
            HStack(spacing: 6) {
              Text(context.state.statusText)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(context.state.isRunning ? Color(red: 0.29, green: 0.87, blue: 0.63) : .white.opacity(0.75))
                .lineLimit(1)
              Spacer(minLength: 4)
              if context.state.isRunning {
                Text(context.attributes.startedAt, style: .timer)
                  .font(.system(size: 11, weight: .semibold).monospacedDigit())
                  .foregroundStyle(.white.opacity(0.65))
              } else {
                Text("Done")
                  .font(.system(size: 11, weight: .semibold))
                  .foregroundStyle(Color(red: 0.29, green: 0.87, blue: 0.63))
              }
            }
          }
          .padding(.top, 2)
        }
      } compactLeading: {
        HStack(spacing: 4) {
          Circle()
            .fill(context.state.isRunning ? Color(red: 0.29, green: 0.87, blue: 0.63) : Color(red: 0.51, green: 0.55, blue: 0.97))
            .frame(width: 7, height: 7)
          Image(systemName: "wand.and.stars")
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(.white)
        }
      } compactTrailing: {
        if context.state.isRunning {
          Text(context.attributes.engineLabel)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.white.opacity(0.9))
            .lineLimit(1)
        } else {
          Image(systemName: "checkmark.circle.fill")
            .font(.system(size: 12))
            .foregroundStyle(Color(red: 0.29, green: 0.87, blue: 0.63))
        }
      } minimal: {
        ZStack {
          Circle()
            .fill(context.state.isRunning ? Color(red: 0.29, green: 0.87, blue: 0.63).opacity(0.24) : Color.white.opacity(0.14))
          Image(systemName: "wand.and.stars")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(context.state.isRunning ? Color(red: 0.29, green: 0.87, blue: 0.63) : .white)
        }
      }
      .widgetURL(deepLinkURL(for: context.attributes))
    }
  }

  @ViewBuilder
  private func lockScreenBanner(context: ActivityViewContext<ThinkRunActivityAttributes>) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Circle()
            .fill(context.state.isRunning ? Color(red: 0.10, green: 0.50, blue: 0.35) : Color(red: 0.27, green: 0.34, blue: 0.78))
            .frame(width: 8, height: 8)
          Text("Dereks Wand")
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(.primary)
          Text("· \(context.attributes.repoName) · \(context.attributes.engineLabel)")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        Spacer()
        if context.state.isRunning {
          Text(context.attributes.startedAt, style: .timer)
            .font(.system(size: 12, weight: .semibold).monospacedDigit())
            .foregroundStyle(.secondary)
        } else {
          Text("Ready")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(Color(red: 0.10, green: 0.50, blue: 0.35))
        }
      }

      Text(context.attributes.roomTitle)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(.primary)
        .lineLimit(1)

      HStack(spacing: 6) {
        Text(context.state.statusText)
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
          .lineLimit(1)
        if context.state.queuedCount > 0 {
          Spacer()
          Text("\(context.state.queuedCount) queued")
            .font(.system(size: 11, weight: .semibold))
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule().fill(Color.secondary.opacity(0.16)))
        }
      }
    }
    .padding(14)
    .activityBackgroundTint(Color(.systemBackground).opacity(0.92))
  }

  private func deepLinkURL(for attrs: ThinkRunActivityAttributes) -> URL {
    let eng = attrs.engine.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? attrs.engine
    let sid = attrs.sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? attrs.sessionId
    if !sid.isEmpty {
      return URL(string: "think://room/\(eng)/\(sid)") ?? URL(string: "think://desk")!
    }
    return URL(string: "think://desk")!
  }
}

struct QuickVoiceEntry: TimelineEntry {
  let date: Date
}

struct QuickVoiceProvider: TimelineProvider {
  func placeholder(in context: Context) -> QuickVoiceEntry { QuickVoiceEntry(date: .now) }
  func getSnapshot(in context: Context, completion: @escaping (QuickVoiceEntry) -> Void) {
    completion(QuickVoiceEntry(date: .now))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<QuickVoiceEntry>) -> Void) {
    completion(Timeline(entries: [QuickVoiceEntry(date: .now)], policy: .never))
  }
}

struct ThinkQuickVoiceWidget: Widget {
  let kind = "ThinkQuickVoiceWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: QuickVoiceProvider()) { _ in
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 2) {
          Image(systemName: "mic.fill")
            .font(.system(size: 17, weight: .semibold))
          Text("Wand")
            .font(.system(size: 9, weight: .bold))
        }
      }
      .widgetURL(URL(string: "think://voice"))
      .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Quick Voice")
    .description("Dictate a spell in a new room.")
    .supportedFamilies([.accessoryCircular])
  }
}
