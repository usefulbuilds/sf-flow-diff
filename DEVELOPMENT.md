# Developing Flow Diff

```bash
npm install
npm run build        # bundle the extension and the webview
npm test             # unit tests for the parser, diff and git access
npm run test:vscode  # integration test in a throwaway instance of your installed VS Code
npm run preview      # write preview/index.html from samples/, to check the diagram in a browser
npm run package      # build the .vsix
```

Press F5 in VS Code to run the extension in a development window.

## Layout

- `src/core` is the parser, the diff and the graph layout. It has no VS Code dependency, so it can be tested and previewed on its own.
- `src/webview` is the diagram panel.
- `src/extension.ts` and `src/git.ts` connect the two to VS Code and git.
- `samples/` holds a flow in two versions, used by the tests, the preview and the README screenshots.

## Integration test

`npm run test:vscode` starts a separate instance of the VS Code installed on your machine, with its own empty profile and no other extensions. It needs a short temp path, because VS Code opens a unix socket inside the profile folder. If it fails with `listen EINVAL`, set `FLOW_DIFF_TMP` to a short folder such as `/tmp`.

## README screenshots

The screenshots in `docs/` are taken from the standalone preview. After `npm run preview`, open `preview/index.html` in a browser; add `#Element_Name` to the address to open with that element selected.
