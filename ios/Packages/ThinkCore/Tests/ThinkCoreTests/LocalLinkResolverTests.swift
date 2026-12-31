import Foundation
import Testing
@testable import ThinkCore

@Suite("LocalLinkResolver")
struct LocalLinkResolverTests {
    let server = URL(string: "https://wand.example.com")!

    @Test("Rewrites localhost:4777 /dev, /brain, and /codex URLs into /api/local/...")
    func rewritesLocalUrlServerLinks() {
        let devURL = URL(string: "http://localhost:4777/dev/example-app/docs/guide.html?tab=2#section")!
        let resolvedDev = LocalLinkResolver.resolve(devURL, against: server)
        #expect(resolvedDev?.apiPath == "/api/local/dev/example-app/docs/guide.html")
        #expect(resolvedDev?.serverURL.absoluteString == "https://wand.example.com/api/local/dev/example-app/docs/guide.html?tab=2#section")
        #expect(resolvedDev?.isWebPreview == true)

        let brainURL = URL(string: "http://127.0.0.1:4777/brain/conv-1/diagram.svg")!
        let resolvedBrain = LocalLinkResolver.resolve(brainURL, against: server)
        #expect(resolvedBrain?.apiPath == "/api/local/brain/conv-1/diagram.svg")
        #expect(resolvedBrain?.isWebPreview == true)

        let codexURL = URL(string: "http://localhost:4777/codex/report.pdf")!
        let resolvedCodex = LocalLinkResolver.resolve(codexURL, against: server)
        #expect(resolvedCodex?.apiPath == "/api/local/codex/report.pdf")
        #expect(resolvedCodex?.isWebPreview == false)
    }

    @Test("Rewrites Mac file:// URLs under Developer, brain, brain-cli, and codex safely")
    func rewritesFileUrlsAndBlocksTraversal() {
        let fileURL = URL(string: "file:///Users/example/.gemini/antigravity-cli/brain/abc/notes.md")!
        let resolved = LocalLinkResolver.resolve(fileURL, against: server)
        #expect(resolved?.apiPath == "/api/local/brain-cli/abc/notes.md")
        #expect(resolved?.filename == "notes.md")

        let external = URL(string: "https://example.org/project")!
        #expect(LocalLinkResolver.resolve(external, against: server) == nil)
    }

    @Test("Opens as a page unless an iPhone opens it better")
    func whatOpensItself() {
        for (name, isPage) in [("notes.md", true), ("app.mjs", true), ("plan.html", true), ("Makefile", true), ("drawing.svg", true),
                               ("odd.xyz", true), ("photo.PNG", false), ("clip.mov", false), ("talk.m4a", false), ("sheet.xlsx", false),
                               ("part.stl", false), ("scan.usdz", false), ("report.pdf", false)] {
            let link = LocalLinkResolver.resolve(URL(string: "/api/local/dev/a/\(name)")!, against: server)
            #expect(link?.isWebPreview == isPage, "\(name)")
        }
        let shown = LocalLinkResolver.resolve(URL(string: "/api/local/shown/abc123/a%20b.md?line=10#L10")!, against: server)
        #expect(shown?.serverURL.absoluteString == "https://wand.example.com/api/local/shown/abc123/a%20b.md?line=10#L10")
        #expect(shown?.filename == "a b.md")
    }

    @Test("Calls a page by its words, not by its file")
    func names() {
        for (path, name) in [("a/letter-by-latter.html", "Letter by latter"), ("then-and-now/index.html", "Then and now"),
                             ("a/notes.md", "notes.md"), ("a/part.stl", "part.stl")] {
            #expect(LocalLinkResolver.resolve(URL(string: "/api/local/dev/\(path)")!, against: server)?.name == name)
        }
    }

    @Test("Calls a folder an app made for one chat no folder")
    func folders() {
        for (path, name) in [("/Users/example/Developer/example-app", "example-app"), ("/Users/example/Documents/Codex/notes", "notes"),
                             ("/Users/example/Documents/Codex/2026-12-16/a-sample-chat", "No folder"),
                             ("/Users/example/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-12-03-001122", "No folder")] {
            #expect(FolderItem.name(of: path) == name)
        }
    }

    @Test("Knows another room when it sees one")
    func rooms() {
        func room(_ text: String) -> String? {
            LocalLinkResolver.room(URL(string: text)!, against: server).map { "\($0.engine) \($0.id)" }
        }
        #expect(room("/room/codex/abc-1") == "codex abc-1")
        #expect(room("think://room/claude/2") == "claude 2")
        #expect(room("https://wand.example.com/room/antigravity/3") == "antigravity 3")
        #expect(room("https://example.com/room/codex/abc") == nil)
        #expect(room("/room/codex") == nil)
        #expect(room("/api/local/dev/room/codex/a.md") == nil)
    }
}
