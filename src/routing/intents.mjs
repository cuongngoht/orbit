// What a prompt is ABOUT, as data: a few broad intents, and the requirements
// each one implies. No model is asked -- this runs on every prompt, before the
// host has answered anything, so it is a table and a Set lookup.
//
// Broad on purpose. An intent is the question "which kind of help is this",
// and there are sixteen; which RESOURCE helps is decided downstream by what each
// resource says it provides (src/routing/select.mjs), never here. So a cue is a
// generic English word, and never a product, a vendor or a
// resource's name: those arrive as a resource's own `signals`, from the
// catalogs the plugin ships.
//
// A cue is at most three terms (src/routing/terms.mjs GRAM_LIMIT). The intent
// with the most cues in the prompt wins, the first row winning a tie; two cues
// or more is `high` confidence, one is `low`. None is `general`, which requires
// nothing -- and a prompt that requires nothing is routed nowhere.
//
// `autonomous-engineering` sits right before `investigation`: "fix the refund rule autonomously
// with autonomous engineering" carries the investigation cue "autonomous" inside its own words, and a
// change driven to verified is not an investigation -- while "autonomous qa on the orders screen"
// has no engineering cue at all and stays one. "autonomously" alone is one cue, so a prompt with more
// words of another intent ("explore the screen autonomously and find bugs") stays that intent.
//
// `investigation` sits right before `qa`: "find out why Save sends two
// requests" or "can tenant B read tenant A's data" is a question for an
// investigation, and on a tie with a test word it stays one -- while "write a
// test case" or "run the regression" has no investigation word at all, so an
// ordinary QA question never pays for an autonomous exploration.
//
// `requirements` sits after `qa` and `investigation` and BEFORE `development`: "implement PBI
// 4312" has one development word and one requirement word, and on that tie a work item is settled
// before it is built -- while "write a test plan for PBI 4312" has two QA words and stays a QA
// question. Its cues are the generic words for a work item. A bare "issue" is not one: "there is
// an issue with the handler" is about code, and "issue number" or "issue id" is about an item.
//
// `environment` sits after `qa`, `investigation` and `reporting` and BEFORE `database`,
// `browser`, `mcp-tooling`, `development` and `documentation`: "how do I run the app" has one
// documentation word and one environment phrase, and on that tie running it is the question --
// while "run the project tests" has a test word of its own and stays a QA question, and
// "implement the handler and run the app" keeps its change because `development` has more words.
// Its cues are the generic phrases for running a project and for the place it runs in. Not one
// names a language, a package manager or a vendor: which tool a project needs is what its own
// files say, discovered, never a cue here.
//
// `development` sits after `qa`, so "fix the failing test" stays a test
// question, and before `documentation`, so "how do I implement ..." is a change
// to make rather than a page to read. "fix" and "bugs" are its words too (1.8.6): "fix the two refund
// bugs so their tests pass" asks for a change to the code, and the tests it must pass do not make it a QA
// question -- while in "find bugs" or "identify bugs" the word is part of an investigation's own phrase, and a cue
// inside another intent's longer cue counts for that intent alone (src/routing/classify.mjs, 1.8.7). `reporting` sits right after `qa`, so a
// "test report" stays a test question on the tie, while "the PO report on PR
// review time" has more of its own words than code review has.
//
// `security` (0.5.0) sits after `development` and before `documentation`: "add authorization to the endpoint" is a
// change on the tie, and "is our API protected against OWASP" a security question. Its cues are the words of an
// assessment and of a control, never a standard's catalog: which catalog is in effect is a person's, in Orbit Control.
// It is also one of the verification owners a change can span (src/routing/strategy.mjs, `several-owners`).
//
// REFINEMENTS within `*` reach what no broad intent asks for (0.5.0): a system graph, a playbook's improvement, a
// specification's acceptance criteria and a mission -- and (0.6.0, U5) a technical question to be answered from a
// source for the version a project pins. Each requirement is one a resource's own signals still gate, so
// the refinement asks and the resource's own words decide -- "our mission statement" asks for no mission.
//
// `with` and `verbs` (0.7.0) are for a request it takes more than one word to recognise, and each is a condition of its
// own: a word that has to stand somewhere beside the cue, a verb that has to act on it. "Add the export endpoint" names a
// movement and nothing Orbit keeps; "what are our knowledge gaps?" names what Orbit keeps and no movement; only the two
// together ask for a transfer. A verb says it only of what comes after it, because most products export, import and
// restore something: "what did we learn about the import job?" moves nothing, and in Vietnamese the two verbs are the
// everyday words for goods received and issued. `leads` puts what such a row asks for before what any other word does.

export const GENERAL = "general";

export const INTENTS = [
  { id: "code-review", cues: ["review", "reviews", "pr", "pull request", "merge request", "diff", "code review", "review code", "rà soát code", "rà soát mã", "xem lại code", "đánh giá code"], requires: ["code.review", "repository.read"] },
  { id: "architecture", cues: ["architecture", "architectural", "boundary", "boundaries", "layering", "dependency direction", "module structure", "made of", "belong", "belongs", "already exists", "already exist", "already handle", "already handles", "reverse engineer", "reverse engineering", "system graph", "topology", "talks to what", "kiến trúc", "ranh giới", "phân tầng", "đặt ở đâu", "thuộc về đâu", "cấu trúc module"], requires: ["architecture.context", "technology.context"] },
  { id: "engineering", cues: ["convention", "conventions", "coding style", "code style", "best practice", "best practices", "how we build", "quy ước", "quy chuẩn", "phong cách code", "cách viết code"], requires: ["engineering.context"] },
  { id: "autonomous-engineering", cues: ["autonomous engineering", "autonomously", "until verified", "implement autonomously", "fix autonomously", "on your own", "verified commit", "tự làm", "tự động làm", "tự xử lý"], requires: ["engineering.execution"] },
  { id: "investigation", cues: ["investigate", "investigation", "find bugs", "find bug", "find a bug", "identify bugs", "hunt for bugs", "look for bugs", "bug hunt", "autonomous", "autonomous qa", "explore", "tenant", "tenants", "cross tenant", "tenant isolation", "duplicate request", "duplicate requests", "two requests", "two api requests", "requests twice", "ui to database", "database record", "điều tra", "tìm lỗi", "tìm bug", "săn lỗi", "khám phá"], requires: ["qa.investigation"] },
  { id: "qa", cues: ["test", "tests", "testing", "regression", "test case", "test cases", "test plan", "qa", "qc", "e2e", "end to end", "smoke test", "smoke tests", "ui map", "kiểm thử", "hồi quy", "ca kiểm thử", "kịch bản test", "viết test", "chạy test"], requires: ["qa.execution"] },
  { id: "reporting", cues: ["report", "reports", "reporting", "po", "po report", "product owner", "project report", "status report", "sprint report", "weekly report", "monthly report", "burndown", "velocity", "throughput", "cycle time", "lead time", "aging", "forecast", "báo cáo", "báo cáo sprint", "dự báo"], requires: ["project.reporting"] },
  { id: "environment", cues: ["dev container", "devcontainer", "dev environment", "development environment", "local environment", "runtime environment", "run locally", "start locally", "run the app", "start the app", "run this app", "start this app", "run the application", "start the application", "run the project", "start the project", "run this project", "start this project", "port conflict", "port in use", "get it running", "get this running", "running locally", "run it locally", "on my machine", "on this machine", "needs to run", "need to run", "how to run", "run here", "operating systems", "will not start", "won't start", "doesn't start", "fails to start", "already in use", "chạy ứng dụng", "chạy app", "chạy dự án", "chạy local", "môi trường dev", "xung đột cổng", "trên máy này", "chạy trên máy", "máy này chạy", "không start được", "không chạy được"], requires: ["runtime.discovery"] },
  { id: "database", cues: ["sql", "database", "db", "query", "queries", "row", "rows", "stored procedure", "csdl", "truy vấn", "bản ghi", "câu truy vấn"], requires: ["database.query"] },
  { id: "browser", cues: ["browser", "screenshot", "web page", "headless", "trình duyệt", "chụp màn hình"], requires: ["browser.automation", "browser.session"] },
  { id: "release", cues: ["release", "ship", "publish", "version bump", "bump the version", "changelog", "phát hành", "xuất bản", "tăng phiên bản"], requires: ["release.gate"] },
  { id: "mcp-tooling", cues: ["mcp", "mcp server", "mcp servers", "cli tool", "install tool", "runtime", "control panel", "Orbit Control", "cài công cụ", "bảng điều khiển"], requires: ["mcp.management", "tool.management", "control.panel"] },
  { id: "requirements", cues: ["requirement", "requirements", "pbi", "work item", "user story", "backlog item", "ticket", "issue number", "issue id", "acceptance criteria", "acceptance criterion", "as a user", "đặc tả", "nghiệm thu"], requires: ["requirement.snapshot"] },
  { id: "development", cues: ["implement", "implementation", "implementing", "feature", "new feature", "refactor", "refactoring", "rename", "method", "function", "class", "endpoint", "handler", "backend", "frontend", "bug", "bugs", "bug fix", "bugfix", "fix", "fixes", "fixing", "write code", "code change", "develop", "webhook", "add support", "add a rule", "add the rule", "add that rule", "add a field", "add validation", "rework", "sửa", "sửa lỗi", "sửa bug", "thêm tính năng", "tính năng", "đổi tên", "tái cấu trúc", "viết code", "triển khai", "thêm quy tắc", "cập nhật code"], requires: ["development.implementation"] },
  { id: "security", cues: ["security", "security audit", "security assessment", "security controls", "access control", "authorization", "owasp", "asvs", "bảo mật", "phân quyền", "quyền truy cập", "lỗ hổng"], requires: ["security.assessment"] },
  { id: "documentation", cues: ["how does", "how do", "how to", "what does", "what is", "what are", "difference between", "documentation", "docs", "explain", "api reference", "giải thích", "làm sao", "như thế nào", "là gì", "tài liệu", "khác nhau"], requires: ["documentation.search", "technology.context"] },
];

// ---- what Orbit knows, moved to another computer (0.7.0, ADR 0066) ----
//
// The router only advises, and a request it misses still meets the skill's own description. One it takes for a transfer
// that is none sends somebody's failing test, bug or report to the wrong place. So it takes WHAT is to be moved and THAT it
// moves, and the more people use a word for something else, the more has to stand beside it. Only two things ask for a
// transfer alone: the name of the file it travels as, and a phrase that holds both. A project whose own files end in
// `.orbit`, or whose own data is about orbits, pays for that, and is the one that does.

// That it moves: a verb, a verb that points back at what was already named, or another computer.
const MOVED = ["export", "exporting", "exported", "import", "importing", "imported", "xuất", "nhập", "nạp"];
const MOVING = [...MOVED, "transfer", "transferring", "sync", "back up", "backing up", "backup", "restore", "restoring", "đồng bộ", "sao lưu", "khôi phục"];
const HANDLING = [...MOVING, "move", "moving", "copy of", "undo", "roll back", "rollback", "chuyển", "hoàn tác"];
const POINTS_BACK = [
  ...["export", "exporting", "import", "importing", "restore", "restoring"].flatMap((verb) => ["it", "them", "that", "those"].map((it) => `${verb} ${it}`)),
  ...["back it up", "back them up", "undo it", "undo that", "export nó", "import nó", "xuất nó", "nhập nó", "nạp nó", "export riêng", "xuất riêng"],
];
const ELSEWHERE = [
  ...["another", "other", "new", "old"].flatMap((which) => ["machine", "computer", "laptop", "pc"].map((what) => `${which} ${what}`)),
  ...["switching", "changing"].flatMap((how) => ["machines", "computers", "laptops"].map((what) => `${how} ${what}`)),
  ...["khác", "cũ", "mới"].flatMap((which) => ["máy", "máy tính", "laptop"].map((what) => `${what} ${which}`)),
  ...["sang máy", "qua máy", "từ máy", "bên máy", "đổi máy", "đổi laptop", "thay máy", "cài lại máy", "cài lại win"],
];

// What is moved. OURS: nobody but somebody who uses Orbit says it.
const OURS = [
  ...["orbit knowledge", "orbit intelligence", "orbit data", "orbit's data", "orbit learned", "orbit has learned", "orbit knows", "orbit picked up", "everything orbit"],
  ...["orbit file", "orbit package", "orbit backup", "orbit export", "orbit import"],
  ...["kiến thức orbit", "kiến trúc orbit", "dữ liệu orbit", "những gì orbit", "orbit đã học", "orbit học được", "orbit biết", "orbit đã biết", "orbit đang biết", "orbit đang lưu", "orbit phân tích", "file orbit", "gói orbit"],
];

// The file it travels as, by its name. The folder Orbit keeps everything in is called `.orbit`, and is no such file.
const PACKAGES = ["*.orbit", ".orbit file", ".orbit package", "file .orbit", "gói .orbit"];

// By its kind, or by who learned it: a transfer's own verb has to act on it.
const BY_KIND = [
  ...["project knowledge", "project intelligence", "knowledge of this", "knowledge about this", "knowledge gap", "knowledge gaps", "architecture facts", "engineering facts", "engineering intelligence"],
  ...["generated skill", "generated skills", "generated playbook", "generated playbooks", "orbit skills", "skills orbit", "orbit made", "orbit wrote", "orbit generated", "orbit created"],
  ...["everything i learned", "everything we learned", "you learned", "you've learned", "you have learned"],
  ...["skill orbit", "skill đã sinh", "skill đã tạo", "skill tự sinh", "skill tự tạo", "skill được sinh", "skill sinh ra", "playbook đã sinh", "playbook đã tạo", "bài học rút", "học đã rút"],
  ...["orbit viết", "orbit tạo", "orbit sinh", "bạn đã học", "bạn học được"],
];

// Everyday words: a chatbot is fed knowledge, a diagram of the architecture is exported, a project's office keeps the
// lessons it learned, a satellite has an orbit, and anybody is asked to use what they know.
const EVERYDAY = ["orbit", "knowledge", "architecture", "lessons learned", "learned lessons", "lessons from our", "what you know", "everything you know", "kiến thức", "tri thức", "kiến trúc", "gì bạn biết"];

// "This file", "this skill" and "this backup" are whatever somebody has in front of them, most often a source file, a
// host's own skill and a database's dump. Three sentences are a transfer all the same, each for what it says besides: what
// is missing is synced FROM the file, the skill comes in and is NOT to be active, the backup is looked at BEFORE it is
// imported.
const OUT_OF_IT = ["from this file", "từ file này", "từ file đó"];
const NOT_ACTIVE = ["don't activate", "not activate", "without activating", "chưa kích hoạt", "không kích hoạt", "đừng kích hoạt"];
const LOOKED_AT_FIRST = ["before importing", "before import", "before i import", "trước khi import", "trước khi nhập", "trước khi nạp"];

// Orbit and its movement in one phrase, a word for each.
const ASKED_OUTRIGHT = ["export orbit", "orbit export", "back up orbit", "backup orbit", "orbit backup", "orbit xuất", "xuất orbit", "nhập orbit", "nạp orbit", "sao lưu orbit"];

// The intents of a prompt that is at work on nothing else: it asks, or none of its words say what it is about. One at
// work on something -- a change, a test, a review, a release -- is about THAT, and has to say all three: what, that it
// moves, and to which computer. So has one that names what is moved by an everyday word, but for the three sentences above.
const ASKING = [GENERAL, "architecture", "engineering", "environment", "documentation"];

const TRANSFERS = [
  { within: ["*"], cues: [...OURS, ...PACKAGES, ...BY_KIND], verbs: HANDLING, with: ELSEWHERE },
  { within: ASKING, cues: EVERYDAY, verbs: HANDLING, with: ELSEWHERE },
  { within: ASKING, cues: [...PACKAGES, ...ASKED_OUTRIGHT] },
  { within: ASKING, cues: OURS, verbs: HANDLING },
  { within: ASKING, cues: OURS, with: [...ELSEWHERE, ...POINTS_BACK] },
  { within: ASKING, cues: BY_KIND, verbs: MOVING },
  { within: ASKING, cues: BY_KIND, with: POINTS_BACK },
  { within: [GENERAL], cues: ["knowledge", "kiến thức", "tri thức"], verbs: ["sync", "đồng bộ"], with: OUT_OF_IT },
  { within: [GENERAL], cues: ["this skill", "this playbook", "skill này", "playbook này"], verbs: MOVED, with: NOT_ACTIVE },
  { within: [GENERAL], cues: ["this backup", "file backup này"], with: LOOKED_AT_FIRST },
].map((row) => ({ ...row, leads: true, requires: ["intelligence.transfer"] }));

// Narrower requirements a cue adds, but only inside the intents it names
// (`*`: any intent, `general` included). "plan" means a test plan inside a QA
// prompt; inside a release prompt it means nothing this table knows.
export const REFINEMENTS = [
  { within: ["qa"], cues: ["plan", "test plan", "scenario", "scenarios", "coverage", "acceptance criteria", "what to test", "should test", "should we test", "kế hoạch", "kịch bản", "độ bao phủ"], requires: ["qa.planning"] },
  { within: ["qa"], cues: ["failed", "failing", "failure", "flaky", "why did", "fail", "fails", "bị fail", "thất bại", "vì sao", "tại sao"], requires: ["failure.classification"] },
  { within: ["qa"], cues: ["write", "author", "new case", "add a case", "viết", "thêm case"], requires: ["qa.authoring"] },
  { within: ["qa", "browser"], cues: ["map", "locator", "selector", "drift", "drifted"], requires: ["ui.mapping", "ui.map-repair"] },
  { within: ["qa", "browser", "investigation"], cues: ["explore", "exploratory", "khám phá"], requires: ["ui.exploration"] },
  { within: ["qa"], cues: ["lesson", "lessons", "learned", "bài học", "rút ra"], requires: ["qa.lessons"] },
  { within: ["qa"], cues: ["invalid", "invalid case", "query check", "dsl", "không hợp lệ"], requires: ["qa.case-repair"] },
  { within: ["engineering"], cues: ["taught", "teach", "this session", "phiên này"], requires: ["engineering.observation"] },
  { within: ["development", "qa", "investigation"], cues: ["pbi", "work item", "user story", "backlog item", "ticket", "issue number", "issue id"], requires: ["requirement.snapshot"] },
  { within: ["development"], cues: ["docs", "documentation", "api reference", "sample", "samples", "tài liệu"], requires: ["documentation.search"] },
  { within: ["development", "requirements"], cues: ["autonomously", "autonomous engineering", "until verified", "on your own", "tự làm"], requires: ["engineering.execution"] },
  { within: ["*"], cues: ["where to start", "where do i", "what next", "should i start", "đầu từ đâu"], requires: ["workflow.navigation"] },
  { within: ["*"], cues: ["reverse engineer", "reverse engineering", "talks to what", "system graph", "topology"], requires: ["architecture.reverse"] },
  { within: ["*"], cues: ["playbook", "playbooks", "self-improvement", "improvement campaign"], requires: ["improvement.campaign"] },
  { within: ["*"], cues: ["acceptance criteria", "acceptance criterion", "nghiệm thu"], requires: ["goal.orchestration"] },
  { within: ["*"], cues: ["research how", "research whether", "research which", "research the", "official docs", "official documentation", "nghiên cứu"], requires: ["research.sourced"] },
  ...TRANSFERS,
  { within: ["*"], cues: ["multi-agent", "multi agent", "orbit satellite", "satellite mission", "use satellite", "with satellite", "as a mission", "run a mission", "start a mission", "nhiều agent"], requires: ["mission.orchestration"] },
];

// What a prompt MARKS (0.5.0, B22, B5), as data the strategy table reads (src/routing/strategy.mjs): a person opting
// out of Orbit, asking to continue the work they have, halting it, or asking how something stands -- and whether it
// asks for a CHANGE at all: a verb that makes something different. That last one is what tells a request to change the
// code from a question that only names code, because development's cues name code as well as ask for a change -- "is
// the orders endpoint protected by access control?" names an endpoint and asks for no change, while "add the export
// endpoint" does. A mark is not an intent and asks for nothing. `at` is how far into the prompt its cue counts:
// `opening`, the first words a person typed (src/routing/terms.mjs OPENING_LIMIT) -- "continue" that opens a prompt
// asks to go on, while one in the middle of a request is part of the request -- or the whole `head`.
//
// A mark may instead be matched by a PATTERN, over the `start` -- the opening as typed, which keeps what no term does.
// `command` (B22 M3) is the one: a prompt whose first token is a slash command -- `/orbit-help fix the refund rule`,
// `/review`, `/a-plugin:its-skill …` -- is a command the person invoked themselves, so what runs is already chosen and
// the router names nothing else (src/routing/strategy.mjs, row `invoked`). A pattern, never a list of commands: whose
// command it is -- Orbit's, another plugin's or the host's own -- the person decided. A path (`/usr/local/bin/x`) is not
// one.
export const MARKS = [
  { id: "command", at: "start", cues: [], pattern: /^\/[A-Za-z][\w.:-]*(?=\s|$)/ },
  { id: "opt-out", at: "head", cues: ["without orbit", "without using orbit", "no orbit", "skip orbit", "not use orbit", "t use orbit", "không dùng orbit", "không cần orbit", "đừng dùng orbit", "khỏi dùng orbit", "khong dung orbit"] },
  { id: "continue", at: "opening", cues: ["continue", "resume", "carry on", "keep going", "pick up where", "go on with", "tiếp tục", "làm tiếp", "tiếp đi", "chạy tiếp", "tiep tuc"] },
  { id: "halt", at: "opening", cues: ["stop", "wait", "pause", "hold on", "halt", "dừng", "dừng lại", "tạm dừng", "chờ đã", "đợi đã", "khoan"] },
  { id: "status", at: "head", cues: ["how far", "any progress", "done yet", "finished yet", "ready yet", "it going", "where are we", "s the status", "is the status", "tới đâu rồi", "đến đâu rồi", "xong chưa", "thế nào rồi", "sao rồi"] },
  { id: "change", at: "head", cues: ["implement", "implementing", "add", "adding", "fix", "fixing", "refactor", "refactoring", "rename", "renaming", "rework", "rewrite", "migrate", "extract", "modify", "create", "remove", "delete", "replace", "introduce", "write code", "change the", "change it", "update the", "update it", "make it", "thêm", "sửa", "đổi tên", "tái cấu trúc", "triển khai", "viết code", "cập nhật", "chỉnh sửa", "xóa", "tạo", "xây dựng"] },
];
