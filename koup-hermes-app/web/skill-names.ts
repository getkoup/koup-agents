import type { IconName } from "./ui.tsx";

/** Plain names for the skills that come with Hermes, in the order they are shown. A skill that is not here keeps its own name and description. */
const LIST: [string, IconName, string][] = [
  ["Office work", "file", `pdf|PDF|Create, read, merge, fill and edit PDF files
microsoft-office|Microsoft Office|Create, read and edit Word, PowerPoint and Excel files
document-to-action-items|Tasks from documents|Find duties, deadlines and tasks in a document
meeting-action-items|Tasks from meetings|Turn meeting notes into decisions and tasks
weekly-review-planning|Weekly planning|What is open, what is stuck, and a plan for next week
teams-meeting-pipeline|Teams meetings|Summaries of Teams meetings
obsidian|Obsidian|Read, search and write notes in Obsidian
maps|Maps|Find places, routes and time zones
product-price-monitor|Price watch|Watch a price and say when it reaches a target
koup-artifacts|Koup artifacts|Make good charts, reports, dashboards and pages`],
  ["Research", "search", `competitor-news-monitor|Competitor news|Follow named companies and report important news
grounded-citations|Answers with sources|Back up answers and documents with sources
arxiv|Science papers|Search arXiv by word, author or field
youtube-content|YouTube|Turn video transcripts into summaries and posts
blocked-page-recovery|Blocked pages|What to do when a web page does not open`],
  ["Messages and social", "chat", `email-inbox-triage|Inbox sorting|Sort an inbox and draft replies
himalaya|Email|Read and send email from the terminal
xurl|X (Twitter)|Search, post and send messages on X`],
  ["Design and video", "image", `claude-design|Page design|Landing pages, decks and prototypes
popular-web-designs|Web design styles|54 real design systems to work from
baoyu-infographic|Infographics|21 layouts in 21 styles
architecture-diagram|System diagrams|Dark diagrams of systems and servers
humanizer|Natural writing|Make a text sound like a person wrote it
manim-video|Explainer videos|Animated maths and how-it-works videos
p5js|Interactive art|Drawings and 3D that move in the browser
ascii-video|ASCII video|Turn a video into coloured letters
songwriting-and-ai-music|Songs|Song texts and prompts for AI music`],
  ["Coding", "gear", `github|GitHub|Pull requests, issues, reviews and repositories
codebase-inspection|Code overview|Size, languages and parts of a codebase
dogfood|App testing|Try a web app and report the bugs
requesting-code-review|Code review|Check code before it is saved
simplify-code|Simplify code|Clean up recent code changes
spike|Quick experiments|Test an idea before building it
systematic-debugging|Finding bugs|Find the real cause before fixing
test-driven-development|Tests first|Write the tests before the code`],
  ["AI agents", "bot", `claude-code|Claude Code|Give coding work to Claude Code
codex|Codex|Give coding work to Codex
computer-use|Computer use|Work with programs on a desktop
hermes-agent|Hermes|Use and set up Hermes itself`],
];
export const GROUPS = LIST.map(([name, icon]) => ({ name, icon }));
export const NAMES = new Map(LIST.flatMap(([group, icon, rows]) => rows.split("\n").map((row) => { const [id, name, text] = row.split("|") as [string, string, string]; return [id, { name, text, group, icon }] as const; })));
