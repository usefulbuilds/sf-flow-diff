# Flow Diff for Salesforce

See what changed in a Salesforce Flow as a diagram instead of XML.

![A flow drawn as a diagram, with added, removed and changed elements highlighted](docs/overview.png)

A flow's metadata file is hundreds of lines of XML, and a small change to the flow can touch dozens of them. That makes flow changes hard to review in a text diff, whether you made them, a teammate did, or an AI coding assistant edited the file for you.

Flow Diff reads both versions of the file and shows the difference the way you think about a flow: which elements were added, removed or changed, and where the connections now lead.

## Features

- **Visual diff.** The flow is drawn as a diagram. Added elements are green, removed are red, changed are amber. New and removed connections are marked the same way.
- **Readable details.** Click an element to see each property that changed, with the old and new value: `{!$Record.Amount} ≥ 50000` becomes `{!$Record.Amount} ≥ 100000`.
- **Compares with git.** Check your uncommitted changes against the last commit, or against any branch, tag or commit.
- **Updates live.** The diagram redraws as the file changes, including unsaved edits and edits made by other tools.
- **No noise.** Reordered XML, reformatting and moved canvas positions are not reported as changes.
- **Private and offline.** Everything runs on your machine. No org connection, no Salesforce CLI, no network access.

![The detail panel listing each changed property of a decision element](docs/detail.png)

## Getting started

1. Install **Flow Diff for Salesforce** from the Extensions view in VS Code.
2. Open a `.flow-meta.xml` file in a project that uses git.
3. Click the compare button in the editor title bar.

The diagram opens in a new tab. Use **Previous** and **Next** to step through the changes, or pick one from the **Changes** list.

## Commands

All commands are in the Command Palette under **Flow Diff**, and in the right-click menu of flow files in the Explorer.

| Command | Compares your working copy with |
|---|---|
| **Compare Flow with Last Commit (HEAD)** | the last commit |
| **Compare Flow with Branch or Commit…** | a branch you pick, or any commit, tag or expression you type, such as `HEAD~2` or `origin/main` |
| **Compare Flow with Another File…** | another flow file on disk, treated as the older version |

In the diagram:

- Click an element to see its details. **Show in XML** jumps to it in the file.
- Drag to pan, scroll to move, and hold Ctrl or Cmd while scrolling to zoom.
- **Fit** brings the whole flow into view.

## What counts as a change

Flows are compared by meaning, not by text. Elements are matched by API name, then compared property by property.

Reported:

- Elements and resources (variables, formulas, text templates and so on) that were added, removed or changed.
- Connections that now lead somewhere else. An element whose only change is its connections is labelled **Rewired**.
- Flow settings such as API version, status and description.

Ignored:

- The order of elements in the file, indentation and formatting.
- Canvas positions.

## Requirements

- VS Code 1.85 or later.
- Git, for comparing with a commit or branch. Comparing two files works without it.

## Known limits

- The diagram uses its own top-to-bottom layout. It does not reproduce the positions from Flow Builder.
- An element whose API name was changed appears as one removed element and one added element.
- Less common element types are compared in full, but some of their properties are labelled with names taken from the metadata rather than from Flow Builder.
- A file that is not valid XML is reported with the line of the error instead of being compared.

## Feedback

Found a flow that draws oddly, or a change that is described unclearly? [Open an issue](https://github.com/usefulbuilds/sf-flow-diff/issues) with the element's XML.

To build the extension from source, see [DEVELOPMENT.md](DEVELOPMENT.md).

## Licence

[MIT](LICENSE)

---

Built by [Useful Builds](https://github.com/usefulbuilds). Not affiliated with or endorsed by Salesforce.
