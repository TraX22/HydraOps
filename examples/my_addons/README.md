# Example add-ons

An add-on of your own is a folder inside `my_addons/`, in the data folder of your installation, with two files:

```
my_addons/
  get_current_time/
    addon.json     what the add-on is and what it brings
    index.ts       its tools
```

To try the example, copy its folder there and press **Reload** in the Add-ons view.

## `index.ts`: the tools

It exports one or more tools (`index.js` works too):

```ts
import { z } from "zod";

export const myTool = {
  name: "my_tool",                          // snake_case, unique
  description: "What it does (the model reads this to decide when to use it)",
  schema: z.object({                        // the arguments the model passes
    text: z.string().describe("What this argument is"),
  }),
  execute: async ({ text }: { text: string }) => {
    return `result: ${text}`;               // a string, or JSON.stringify(...)
  },
};
```

`zod` and what Node.js brings are available to import.

## `addon.json`: what the add-on is

```json
{
  "schema": 1,
  "name": "my_addon",
  "title": "My add-on",
  "version": "1.0.0",
  "author": "you",
  "license": "MIT",
  "description": "One or two sentences on what it gives the agent.",
  "tools": {
    "my_tool": "read"
  }
}
```

- `name` is the folder's name: lower case and digits, with single `-` or `_` between them.
- `tools` names every tool the code exports, each with what it does:

| Class | What the tool does |
|---|---|
| `neutral` | Nothing of either: it computes, or reads what is already the user's |
| `read` | Brings in text written by third parties (a page, a feed, an inbox) |
| `acts` | Changes or sends something |
| `both` | Reads third-party text and acts |
| `approve` | Acts, and every call waits for the user's approval |

With this file HydraOps can say what the add-on is before running any of its code, and holds the code to it:

- A tool the code exports and the file does not name is **not loaded**.
- A tool runs under the class the file gives it, whatever the code says of itself.
- A file that cannot be used loads nothing of the add-on; its card says what is wrong.

An add-on without `addon.json` still works as it always did: its card says "Copied in by hand", and a tool that declares no `risk` in its code is treated as `both`.

## In HydraOps

- Add-ons are loaded when HydraOps starts and when you press **Reload** in the Add-ons view: press it after adding or editing one, nothing needs restarting.
- Each has its card in the **Add-ons** view: what it is, its tools, a switch for all of them, which agents have it, and a button to remove it.
- An agent uses a tool only if its `tools.md` names it (`- my_tool`).
- Your add-ons are your code and run unrestricted.

`my_addons/` belongs to you: in an installation from source Git ignores it, so what you keep there never stands in the way of the **Update** button.

The manual has more: [Add-ons & MCP](../../docs/en/08-addons.md).
