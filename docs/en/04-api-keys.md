# API keys & models

## Adding an API key

In **Settings → API Keys** there is one field per provider: OpenAI, Anthropic, Gemini, Groq, xAI, Mistral, DeepSeek, Qwen, Kimi, GLM, MiniMax, OpenRouter and Leonardo. Paste the key and leave the field, or press Enter: it is saved at once, and so is every other setting of this view, which has no Save button. To delete a key, press **Remove** next to it; emptying the field deletes nothing. You don't need to fill them all: with one provider, every agent using its models already works.

![The Settings view, keys always masked](../img/en/config.png)

Keys are **not stored in the project, nor in the database, nor in any `.env`**: they go to a store of their own outside the application (`%APPDATA%\hydraops\keys.json` on Windows) and a local process — the key-proxy — injects them only at the moment of calling the provider. That is why the Settings view shows them masked: that's expected. More in [Security](./13-security.md).

## Using your ChatGPT subscription

If you have a ChatGPT plan (Free, Go, Plus, Pro, or any other OpenAI enables for it; usage limits depend on the plan), you can use it instead of an OpenAI API key. OpenAI offers open-source applications a sign-in ("Sign in with ChatGPT", in preview) through which the user authorizes model requests to be charged to their plan, under a weekly per-app cap they set themselves.

In **Settings → ChatGPT (subscription)** click **Connect with ChatGPT**: the browser on that same computer opens, you sign in to OpenAI and accept the permission. Back in HydraOps the section shows the account (email masked) and the models your plan serves; the model selector groups them as **ChatGPT (plan)**, apart from **APIkey · OpenAI** if you also have a key. Each agent picks one or the other.

Worth knowing:

- HydraOps never sees your password or your ChatGPT conversations: it only gets a permission to query models. The access tokens stay on the computer, next to the keys (`%APPDATA%\hydraops\chatgpt.json`), handled by the key-proxy; they never reach the database or the chat.
- The permission renews itself as long as HydraOps is used at least once a month. If it expires, the section says so and connecting again is enough.
- You set the weekly cap in ChatGPT → Settings → Usage. There are no per-token charges; when the cap is reached the agent's task fails with a clear notice, and you can raise the cap or switch the agent's model with `/model`.
- It works for chat, agents with their tools, scheduled tasks and Telegram. It does not generate images, video or audio: those still need the provider's key.
- When HydraOps runs on another computer than the browser (server mode, a mini PC with no screen), the sign-in ends on a page that does not load: ChatGPT sends the browser back to `http://127.0.0.1:…`, an address of the machine HydraOps runs on, and the browser looks for it on its own. Copy the **whole address of that page** from the address bar and paste it in the section, under *Signing in from another computer?*, then **Finish the sign-in**. It has to be done within ten minutes, in the same attempt. A browser on the same machine (remote desktop, for example) needs none of this. When the Config view is open from another computer, the section says so before you start, so the page that does not load is expected.
- Only OpenAI allows this. Anthropic and Google forbid using their subscriptions from third-party applications, so Claude and Gemini keep going through keys.

To disconnect, **Disconnect** in the same section: the permission is revoked at OpenAI and the tokens are deleted. You can also remove the application from ChatGPT's settings.

## Choosing a model

- **Default model:** in Settings; used when an agent has none of its own.
- **Per-agent model:** in the agent's profile (Agents view). Each agent can use a different provider.

Models from providers with no key appear as "unavailable" until you add theirs.

## Local model

If you have a local OpenAI-compatible server (llama.cpp, LM Studio, vLLM, Ollama…), it is configured with three variables in the project's `.env` file (or the server's, in headless mode):

```bash
LOCAL_LLM_URL=http://127.0.0.1:8080/v1   # your server's URL
LOCAL_LLM_KEY=                           # if your server wants a key; empty otherwise
LOCAL_LLM_MODEL=my-model                 # the name your server announces
```

They live in the `.env` on purpose and the workers re-read it **on every task**: you can switch local servers or models without restarting anything. In the model list, the local one carries the "Local:" label.

If your local server supports vision (a multimodal model with its projector), agents will also be able to see the images you attach in the chat.

## LM Studio

LM Studio (0.4.0 or later) can also be set up as a server of its own, next to the local model above, and then HydraOps picks and loads its models for you:

1. In LM Studio, turn on the local server (Developer tab). If you turned on authentication there, create an API token.
2. In HydraOps, go to **Settings → LM Studio**, enter the server's address (`http://127.0.0.1:1234` by default) and the token. Each is saved when you leave its field.
3. In the **Agents** view, open an agent and pick its model from the **LM Studio** group of the list. The group has one entry, named after the model in use (or just "LM Studio" before one is picked). Save the agent.
4. Open that agent's chat: the model selector is now in its header. It is shown only in the chat of an agent on LM Studio.

The model is not typed: it is picked from the list of the ones LM Studio has downloaded, in **Settings → LM Studio** or in the chat header of an agent that uses LM Studio. The list shows each model's size, the longest context it takes (and, for a loaded one, the context it has in memory), whether it sees images, and a warning on the ones not trained to call tools.

One model is in use for every agent on LM Studio. Choosing another unloads the language model LM Studio has in memory and loads the new one; embedding models are left alone. HydraOps knows from LM Studio whether the picked model sees images, so there is nothing to set for that.

**Context.** LM Studio sets a model's context (how many tokens it can hold: the instructions, the tools, the conversation and its answer) when it loads the model, and left to itself it may choose a small one. A task of an agent with tools takes several thousand tokens before the conversation starts, so 8k leaves little room for it. In **Settings → LM Studio → Context** choose how many tokens models are loaded with, from 8k to 128k, or leave **Automatic** for LM Studio to decide. More context takes more memory. A model that takes less than the chosen number is loaded with its own maximum.

The choice applies the next time a model is loaded. For the model already in memory, press **Reload … with this context**, which appears under the setting when the two differ. The list shows the context each loaded model has, and warns when it is under 16k.

The local model above and LM Studio can be used at once, each by its own agents. If both servers run on the same graphics card, they share its memory.

## Which provider should I use?

Whichever you already have. As a reference: Gemini and Groq have generous free tiers to get started; OpenRouter gives access to many models with a single key; Leonardo is specific to image generation; and a local model costs nothing per task, in exchange for your hardware.
