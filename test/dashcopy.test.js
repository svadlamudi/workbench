// Tests for web/dashutil.js's Copy Ticket: a ticket as the details' header copies it, Markdown to
// paste into a chat, a doc or an agent, and the rich text beside it. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { ticketCopy, ticketFields, nestHeadings, copyDay, keyLinkHTML } = require('../web/dashutil.js');
const { renderMarkdownDoc } = require('../web/markdown.js');
const wbprofile = require('../web/profile.js');
// The profile the helpers read: the example's, everything on.
wbprofile.set(require('./fixtures/profile.json'));
test.after(() => wbprofile.reset());

const URL = 'https://example.atlassian.net/browse/PROJ-1040';
// noon UTC is the same day by every clock the tests may run with
const at = day => `2026-10-${day}T12:00:00Z`;

// ISSUE is PROJ-1040 as GET /api/jira/issue answers it.
const ISSUE = {
  key: 'PROJ-1040', url: URL, summary: 'Copy Ticket beside Open in Jira', status: 'In Progress', category: 'indeterminate', type: 'Story',
  priority: 'High', assignee: 'Jo Example', mine: true, reporter: 'Pat Doe', labels: ['ui', 'workbench'],
  parent: { key: 'PROJ-1022', summary: 'Workbench', status: 'In Progress' }, links: [], created: at(19), updated: at(21),
  description: 'Copy the ticket as **Markdown**.\n\n- the key\n- the link',
  comments: [{ author: 'Pat Doe', created: at(20), body: 'Rich text too, please.' }, { author: 'Jo Example', created: at(21), body: 'Done: `text/html` goes beside it.' }],
};

test('copies a ticket Jira read as Markdown: the key linked, its fields, description and comments', () => {
  const c = ticketCopy({ key: 'PROJ-1040', url: URL, issue: ISSUE, epic: true });
  assert.strictEqual(c.markdown, [
    `# [PROJ-1040](${URL}) Copy Ticket beside Open in Jira`,
    '',
    'Type: Story · Status: In Progress · Priority: High · Assignee: Jo Example · Epic: PROJ-1022 Workbench · Labels: ui, workbench',
    '',
    '## Description',
    '',
    'Copy the ticket as **Markdown**.',
    '',
    '- the key',
    '- the link',
    '',
    '## Comments',
    '',
    '### Pat Doe · 2026-10-20',
    '',
    'Rich text too, please.',
    '',
    '### Jo Example · 2026-10-21',
    '',
    'Done: `text/html` goes beside it.',
    '',
  ].join('\n'));
  assert.strictEqual(c.what, 'PROJ-1040 as Markdown, with its description and 2 comments');
});

test("sets the description's and the comments' own headings under the copy's, outside code", () => {
  const description = '## Problem\n\nIt breaks.\n\n```md\n# not a heading\n```\n\n### Acceptance criteria\n\n- it works';
  const comments = [{ author: 'Pat Doe', created: at(20), body: '# Findings\n\nSee above.\n\n## Detail\n\nMore.' }];
  const md = ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, description, comments } }).markdown;
  assert.ok(md.includes('## Description\n\n### Problem\n\nIt breaks.\n\n```md\n# not a heading\n```\n\n#### Acceptance criteria\n\n- it works\n\n## Comments'), md);
  assert.ok(md.includes('### Pat Doe · 2026-10-20\n\n#### Findings\n\nSee above.\n\n##### Detail\n\nMore.'), md);
  const html = renderMarkdownDoc(md);
  assert.match(html, /<h3[^>]*>Problem<\/h3>/);
  assert.match(html, /<h4[^>]*>Acceptance criteria<\/h4>/);
  assert.match(html, /<h4[^>]*>Findings<\/h4>/);
});

test('nests headings no deeper than ######, and leaves those deep enough alone', () => {
  assert.strictEqual(nestHeadings('# A\n\n###### F', 3), '### A\n\n###### F');
  assert.strictEqual(nestHeadings('#### Deep\n\n##### Deeper', 3), '#### Deep\n\n##### Deeper');
  assert.strictEqual(nestHeadings('No heading\n#hashtag', 3), 'No heading\n#hashtag', '#hashtag is no heading');
  assert.strictEqual(nestHeadings('~~~\n# code\n~~~\n# B', 4), '~~~\n# code\n~~~\n#### B');
  assert.strictEqual(nestHeadings('````\n```\n# code\n````\n# B', 4), '````\n```\n# code\n````\n#### B', 'a shorter fence inside does not close it');
});

test('leaves out a description or comments the issue does not have, and says what went', () => {
  const bare = ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, description: '  \n', comments: [] } });
  assert.ok(!bare.markdown.includes('## Description') && !bare.markdown.includes('## Comments'), bare.markdown);
  assert.strictEqual(bare.what, 'PROJ-1040 as Markdown');
  assert.strictEqual(ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, description: '' } }).what, 'PROJ-1040 as Markdown, with 2 comments');
  assert.strictEqual(ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, comments: [ISSUE.comments[0]] } }).what, 'PROJ-1040 as Markdown, with its description and 1 comment');
  const silent = ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, description: '', comments: [{ author: 'Pat Doe', created: at(20), body: '' }] } });
  assert.ok(silent.markdown.endsWith('## Comments\n\n### Pat Doe · 2026-10-20\n'), silent.markdown);
});

test('names the parent an epic only when it is one, and a field line of only what is known', () => {
  assert.strictEqual(ticketFields(ISSUE, false), 'Type: Story · Status: In Progress · Priority: High · Assignee: Jo Example · Parent: PROJ-1022 Workbench · Labels: ui, workbench');
  assert.strictEqual(ticketFields({ ...ISSUE, parent: null, labels: [], priority: '' }), 'Type: Story · Status: In Progress · Assignee: Jo Example');
  assert.strictEqual(ticketFields({ parent: { key: 'PROJ-1022' } }, true), 'Epic: PROJ-1022');
  assert.strictEqual(ticketFields({}), '');
});

test('an issue Jira read with no assignee is Unassigned; what the board knows names none', () => {
  assert.strictEqual(ticketFields({ status: 'To Do', assignee: '' }), 'Status: To Do · Unassigned');
  assert.strictEqual(ticketFields({ status: 'To Do' }), 'Status: To Do');
});

test('copies what Workbench has of a ticket Jira could not read, or has not yet', () => {
  const known = { summary: 'Copy Ticket beside Open in Jira', type: 'Story', status: 'In Progress', parent: { key: 'PROJ-1022', summary: 'Workbench' } };
  const c = ticketCopy({ key: 'PROJ-1040', url: URL, known, epic: true, missing: 'error' });
  assert.strictEqual(c.markdown, `# [PROJ-1040](${URL}) Copy Ticket beside Open in Jira\n\nType: Story · Status: In Progress · Epic: PROJ-1022 Workbench\n`);
  assert.strictEqual(c.what, 'what Workbench has of PROJ-1040: Jira could not read it');
  assert.strictEqual(ticketCopy({ key: 'PROJ-1040', url: URL, known, missing: 'loading' }).what, 'what Workbench has of PROJ-1040: its Jira details are still loading');
  assert.strictEqual(ticketCopy({ key: 'PROJ-1040', known: {}, missing: 'error' }).markdown, '# PROJ-1040\n', 'no link, no title: the key alone');
});

test("copies a no-ticket item's key, title and brief, the brief's own title heading left out", () => {
  const brief = '# Fix the export copy\n\n## Acceptance criteria\n\n- R-01: the copy exports\n';
  const c = ticketCopy({ key: 'nt-fix-export-copy', known: { summary: 'Fix the export copy' }, brief });
  assert.strictEqual(c.markdown, '# nt-fix-export-copy Fix the export copy\n\n## Acceptance criteria\n\n- R-01: the copy exports\n');
  assert.strictEqual(c.what, 'nt-fix-export-copy as Markdown, with its brief');
  const none = ticketCopy({ key: 'nt-fix-export-copy', known: { summary: 'Fix the export copy' } });
  assert.strictEqual(none.markdown, '# nt-fix-export-copy Fix the export copy\n');
  assert.strictEqual(none.what, 'nt-fix-export-copy as Markdown: it has no brief yet');
  const titled = ticketCopy({ key: 'nt-x', known: { summary: 'Other title' }, brief: '# Its own title\n\nBody\n' });
  assert.strictEqual(titled.markdown, '# nt-x Other title\n\n# Its own title\n\nBody\n', 'a brief titled otherwise keeps its heading');
});

test('dates a comment by the day it was written, by the local clock', () => {
  assert.strictEqual(copyDay(at(20)), '2026-10-20');
  assert.strictEqual(copyDay(''), '');
  assert.strictEqual(copyDay('not a time'), '');
  const c = ticketCopy({ key: 'PROJ-1040', url: URL, issue: { ...ISSUE, comments: [{ author: 'Pat Doe', created: '', body: 'Undated' }] } });
  assert.ok(c.markdown.includes('### Pat Doe\n\nUndated'), c.markdown);
});

test('keeps a link the heading cannot hold whole working, and a summary its own', () => {
  const odd = 'https://example.atlassian.net/browse/PROJ-1040?x=(a) b';
  const c = ticketCopy({ key: 'PROJ-1040', url: odd, issue: { ...ISSUE, summary: '[UI] Copy *it*', description: '', comments: [] } });
  assert.strictEqual(c.markdown.split('\n')[0], '# [PROJ-1040](https://example.atlassian.net/browse/PROJ-1040?x=%28a%29%20b) [UI] Copy *it*');
});

test('Copy Link puts the key linked as its rich text, escaped', () => {
  assert.strictEqual(keyLinkHTML('PROJ-1040', URL), `<a href="${URL}">PROJ-1040</a>`);
  assert.strictEqual(keyLinkHTML('PROJ-1040', 'https://x/browse/PROJ-1040?a=1&b="2"'), '<a href="https://x/browse/PROJ-1040?a=1&amp;b=&quot;2&quot;">PROJ-1040</a>');
  assert.strictEqual(keyLinkHTML('PROJ-1040', ''), '');
});

test("its rich text keeps the link: rendered, the heading links the key to the issue's page", () => {
  const html = renderMarkdownDoc(ticketCopy({ key: 'PROJ-1040', url: URL, issue: ISSUE, epic: true }).markdown);
  assert.match(html, new RegExp(`<h1[^>]*><a href="${URL.replace(/[.?]/g, '\\$&')}">PROJ-1040</a> Copy Ticket beside Open in Jira</h1>`));
  assert.match(html, /<h3[^>]*>Pat Doe · 2026-10-20<\/h3>/);
  assert.match(html, /<li[^>]*>the key<\/li>/);
});
