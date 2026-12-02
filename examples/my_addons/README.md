# Example add-ons

An add-on of your own is a folder inside `my_addons/`, in the data folder of your installation, with two files:

```
my_addons/
  get_current_time/
    addon.json     what the add-on is and what it brings
    index.ts       its tools
```

To try an example, copy its folder there and press **Reload** in the Add-ons view.

- `get_current_time`: the smallest add-on there is, one tool.
- `notes_example`: a template to copy. Its four tools show a tool that waits for the user's approval, data kept between tasks, a file left for the user in the chat, and a search through the agent's earlier tasks.

[Developing add-ons](../../docs/en/17-developing-addons.md), in the manual, is the guide: recipes, what a tool receives, what an add-on cannot do yet, and how to share one.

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

## A service with a key

A tool that calls a service needing a key does not hold it. `addon.json` names the service and the code asks HydraOps to make the request; the key is typed on the add-on's card and put in the request by HydraOps, only towards that address:

```json
"services": {
  "weather": {
    "url": "https://api.example.com/v1",
    "headers": { "Authorization": "Bearer {{secret:WEATHER_API_KEY}}" },
    "secrets": {
      "WEATHER_API_KEY": { "label": "Weather API key", "helpUrl": "https://example.com/account/keys" }
    }
  }
}
```

```ts
execute: async ({ city }: { city: string }, context: any) => {
  const res = await context.hydra.fetch("weather", "/forecast?city=" + encodeURIComponent(city));
  if (!res.ok) return `The weather service answered ${res.status}.`;
  return JSON.stringify(await res.json());
},
```

The second argument of `execute` is the context HydraOps gives the tool; `context.hydra.fetch(service, path, init)` works like `fetch`. The manual has the rules: [A service with a key](../../docs/en/08-addons.md#a-service-with-a-key-services).

## A connection and skills

An add-on can also bring a connection (an MCP server) and skills, and can be only that, with no code. `addon.json` declares them (`connection`, in the words of a catalog connection, and `skills`, the names of folders under `skills/`), and HydraOps puts them where connections and skills always are, marked with the add-on; they are switched, updated and removed with it. The manual has the format: [A connection and skills in an add-on](../../docs/en/08-addons.md#a-connection-and-skills-in-an-add-on).

## In HydraOps

- Add-ons are loaded when HydraOps starts and when you press **Reload** in the Add-ons view: press it after adding or editing one, nothing needs restarting.
- Each has its card in the **Add-ons** view: what it is, its tools, a switch for all of them, which agents have it, and a button to remove it.
- An agent uses a tool only if its `tools.md` names it (`- my_tool`).
- Your add-ons are your code and run unrestricted.

`my_addons/` belongs to you: in an installation from source Git ignores it, so what you keep there never stands in the way of the **Update** button.

The manual has more: [Add-ons & MCP](../../docs/en/08-addons.md).
