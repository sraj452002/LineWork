/* How to use each tool and each page: short steps and tips, shown by the “How to use” buttons (on every
   tool card, in each page's top bar, and in the editor for the view that's open). */

export const HOWTO = {
  /* ---- pages on Home ---- */
  all: { title: 'All files', steps: ['Every file you made is here, newest first. Click one to open it.', 'New File (bottom left, Alt N) starts a blank file, a doc, a diagram or a template.', 'Drag a file onto a folder on the left to group it; ⋯ on a row renames, duplicates, archives or deletes it.', 'Search (/) finds files by name.'], tips: ['Archive hides a file without deleting it; open Archive to bring it back.', 'Back, the menu button and light/dark are at the top left of every page.'] },
  archive: { title: 'Archive', steps: ['Files you archived are kept here, out of the way.', '⋯ on a row → Restore puts it back in All files, or Delete removes it for good.'] },
  tools: { title: 'Tools', steps: ['Pick a category at the top (Diagrams, Databases, Docs & spreadsheets, Automation, Courses, Reverse engineer, Code), or search.', 'Click a tool: it makes a new file that opens in the right view.', '“How to use” on a card shows that tool’s steps.'] },
  apps: { title: 'Apps', steps: ['Your published apps (workflows with a page anyone can use) are listed here.', 'Open one to run it; Copy link shares it.', 'To make one: a workflow → App view (or Tools → Custom app) → Publish.'] },
  courses: { title: 'Course Studio', steps: ['Start a course: Blank, the Interactive sample or a Quiz; or Import a Storyline .story, a SCORM zip or a course file.', 'The course opens in the Course editor: Story View shows every slide; double-click a slide to edit it.', 'Insert text, pictures, shapes, buttons and questions from the ribbon; set when each appears on the Timeline below.', 'Triggers (right) make it interactive: “jump to slide / show layer / change state when the user clicks…”.', 'Preview (F12) plays it; Publish gives a web page or a SCORM package for any LMS.'], tips: ['Right-click objects to arrange, align, lock or add a trigger.', 'Drag the bottom panel’s edge to make the slide bigger, or fold it.'] },
  live: { title: 'Live', steps: ['Everything that runs by itself: active workflows (webhooks, schedules), published pages and apps.', 'Open one to see its link, its last runs, or to turn it off.'] },
  run: { title: 'Run', steps: ['Pick a workflow in the dropdown and press Run.', 'If it asks for input (a form), fill it in and press Run.', 'Watch each step light up; the result shows in the Result tab (side panel).', 'History lists past runs; click one to play it again.', 'If a step stops at an Editor, change what you need and press Save & continue.'], tips: ['The Off / Active switch turns its webhooks and schedules on or off.', 'Fix it opens the failing step in the editor.'] },
  templates: { title: 'Templates', steps: ['Ready-made files: workflows (job applications, course from a topic, alerts…), docs, sheets and diagrams.', 'Click one: a copy is made for you to change and run.'] },
  assistant: { title: 'Nemo AI', steps: ['Type what you want: Nemo can run your workflows and nodes, read your files, write docs and make agents.', 'Missions: give a goal and Nemo plans and does it in the background, asking you before it sends or changes something.', 'Apply for jobs (in Missions): add your resume; it finds jobs, writes letters and applies by email after your yes.', 'Memory: what Nemo remembers about you; remove anything wrong.', 'Agents: your own helpers with their instructions; use them in chats, missions or workflows (AI Agent node).'] },

  /* ---- views in the editor ---- */
  canvas: { title: 'Canvas (diagrams)', steps: ['Write the diagram as code on the left (e.g. web > api > db), or draw on the canvas with the toolbar.', 'Pick the type: architecture, flowchart, sequence, database schema, whiteboard.', 'Drag shapes to move them; double-click to rename; select several with a box or Shift.', 'Export (top right) gives PNG, SVG or PDF; Share gives a link.'], tips: ['AI can draw a diagram from a description (Ctrl J).'] },
  doc: { title: 'Doc', steps: ['Write like in Word: headings, lists, tables, pictures, comments.', 'The ribbon at the top formats text; / starts a block.', 'Export → Word (.docx), PDF or Markdown.'] },
  both: { title: 'Doc + Canvas', steps: ['The doc on one side and its diagrams on the other: write and draw together.'] },
  sheet: { title: 'Sheet', steps: ['Type in cells; start with = for a formula (=SUM(A1:A10)).', 'Select cells to format them, sort, filter or make a chart.', 'Tabs at the bottom add sheets; Export gives .xlsx or CSV.'] },
  db: { title: 'Database', steps: ['Connect: pick PostgreSQL, MySQL, SQL Server, MongoDB or SQLite and paste the connection string.', 'Browse tables and their rows; run SQL in the query box.', 'Draw the schema on the canvas with one click.'] },
  code: { title: 'Code', steps: ['Files and folders on the left; tabs on top, like VS Code.', 'Ctrl P opens a file by name; the terminal runs node, npm, python and git.', 'The visualizer draws flowcharts of your code and steps through runs.'] },
  course: { title: 'Course editor', steps: ['Story View: every scene and slide; double-click a slide to edit it.', 'INSERT adds text, pictures, shapes, buttons, hotspots and questions.', 'Timeline (bottom): drag a bar to change when an object appears; click the ruler to preview that moment.', 'Triggers (right): what happens on click, hover, timeline end…; Layers for pop-ups and feedback.', 'Preview plays the course; Publish → web page or SCORM.'] },
  app: { title: 'App', steps: ['Drag pages, tables, charts and forms onto the canvas, or write the code.', 'Connect buttons and forms to your workflows.', 'Publish gives a link anyone can open (and it shows in the Android app).'] },
  flow: { title: 'Workflow', steps: ['Add a trigger first (Run by hand, Schedule, Webhook, Form…), then steps with ＋.', 'Click a step to set it; use {{ $json.field }} to use what the step before gave.', 'Run (top right) runs it now; each step shows what came out.', 'Turn it Active to let webhooks and schedules start it.'], tips: ['Editor steps stop the run so you can check or change things.', 'Credentials (app accounts) are saved once and reused.'] },
};

// The tools on the Tools page, by name: what each is for, then the steps.
export const TOOL_HOWTO = {
  'Architecture diagram': ['Opens a diagram of services, databases and how they connect.', 'Edit the code on the left (web > api > db) or drag on the canvas.', 'Export as PNG / SVG / PDF.'],
  'Flowchart': ['Steps, decisions and loops: write a > b, a ? yes > c.', 'Drag shapes to tidy; Export when done.'],
  'Sequence diagram': ['Calls between services over time: write user -> api: login.', 'Each line becomes an arrow, in order.'],
  'Whiteboard': ['Draw freely: shapes, arrows, sticky notes, text.', 'Select several to move them together.'],
  'AI diagram': ['Describe a system in a sentence.', 'AI writes a short doc and draws 1–3 diagrams; edit both.'],
  'Connect to a database': ['Paste a connection string (PostgreSQL, MySQL, SQL Server, MongoDB, SQLite).', 'Browse tables and rows; run queries; draw the schema.'],
  'Database schema': ['Starts from an example schema: tables, columns, relationships.', 'Edit the code to add tables; the diagram follows.'],
  'Open a .sql file': ['Pick a schema file, migration or dump.', 'Its CREATE TABLE statements are drawn as tables and links.'],
  'Schema from SQL': ['Paste CREATE TABLE statements.', 'They are drawn as a database schema.'],
  'Design doc': ['A doc with sections ready to fill in: goals, design, risks.', 'Write, add diagrams, export to Word or PDF.'],
  'Spreadsheet': ['A blank sheet: cells, formulas (=SUM), charts.', 'Export as .xlsx or CSV.'],
  'Budget sheet': ['An example budget with totals to learn from.', 'Change the numbers; the totals follow.'],
  'Open an Excel or CSV file': ['Pick a .xlsx, CSV or TSV.', 'It opens as a sheet you can edit and export again.'],
  'Workflow': ['A blank workflow, like n8n.', 'Add a trigger, then steps with ＋; Run to test; Active to let it run by itself.'],
  'Webhook to Slack': ['When another app calls the webhook link, a message goes to Slack.', 'Add your Slack credential, copy the webhook link, turn it Active.'],
  'Check a site every hour': ['Calls a URL every hour; tells Discord when it fails.', 'Set your URL and Discord webhook, turn it Active.'],
  'Form to a sheet': ['A shareable form; each answer becomes a row in a sheet.', 'Turn it Active and share the form link.'],
  'New GitHub issues to Slack': ['Posts each new GitHub issue in a Slack channel.', 'Add GitHub and Slack credentials, turn it Active.'],
  'Feed to Telegram': ['Sends each new blog post (RSS) to a Telegram chat.', 'Set the feed and your bot, turn it Active.'],
  'Custom app': ['Drag pages, tables, charts and forms onto a workflow, or write the code.', 'Publish to share a link (and see it in the Android app).'],
  'Import a workflow': ['Open a Workline or n8n workflow (.json or .zip).', 'It becomes a workflow file to run or change.'],
  'Import a .zip': ['Workflows, sheets, SQL, docs and code in a zip, each made into a file.'],
  'Reverse engineer code': ['Give a project .zip, files or pasted code.', 'Get a report: stack, routes, data model, and diagrams of how files connect.'],
  'Reverse engineer a website': ['Give a web address.', 'Get its technologies, pages, forms and API calls.'],
  'Reverse engineer data': ['Give JSON, CSV or an API response.', 'Get its schema as tables, and a workflow to work with it.'],
  'Reverse engineer a workflow': ['Give an n8n, Make, Zapier, Node-RED or Power Automate export.', 'Get the steps explained and a Workline version.'],
  'Code editor': ['VS Code’s editor in the browser, with files and folders.', 'Ctrl P opens a file; the terminal runs your code.'],
  'Terminal': ['node, npm, git, grep and more, in the browser.'],
  'Python': ['A Python prompt; pip install works.'],
  'Node.js web server': ['A small server with a live preview beside the code.'],
  'Code visualizer': ['Paste code: see it as a flowchart, then step through a run.'],
  'Blank course': ['A course with one title slide.', 'Add slides, objects, triggers and questions; Preview; Publish as web or SCORM.'],
  'Import a course': ['Pick a Storyline .story, a Storyline or SCORM zip, a course file or a published page.', 'Slides, layers, states and triggers come over; check the import note for anything left out.'],
};
export const toolHowto = name => TOOL_HOWTO[name] || (/app|page/i.test(name) ? TOOL_HOWTO['Custom app'] : null);
