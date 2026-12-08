# Claves de API y modelos

## Poner una clave de API

En **Configuración → Claves API** hay un campo por proveedor: OpenAI, Anthropic, Gemini, Groq, xAI, Mistral, DeepSeek, Qwen, Kimi, GLM, MiniMax, OpenRouter y Leonardo. Pegá la clave y salí del campo, o apretá Enter: se guarda en el momento, igual que el resto de esta vista, que no tiene botón Guardar. Para borrar una clave, tocá **Quitar** al lado; vaciar el campo no borra nada. No hace falta rellenarlos todos: con un proveedor ya funcionan los agentes que usen sus modelos.

![La vista Configuración, con las claves siempre enmascaradas](../img/es/config.png)

Las claves **no se guardan en el proyecto, ni en la base de datos, ni en ningún `.env`**: van a un almacén propio fuera de la aplicación (`%APPDATA%\hydraops\keys.json` en Windows) y un proceso local —el key-proxy— las inyecta solo en el momento de llamar al proveedor. Por eso la vista Configuración te las enseña enmascaradas: es lo esperado. Más en [Seguridad](./13-security.md).

## Usar la suscripción de ChatGPT

Si tenés un plan de ChatGPT (Free, Go, Plus, Pro o cualquier otro que OpenAI habilite; los límites de uso dependen del plan), podés usarlo en vez de una clave de OpenAI. OpenAI ofrece a las aplicaciones de código abierto un inicio de sesión ("Sign in with ChatGPT", en vista previa) por el que el usuario autoriza que las consultas a los modelos se descuenten de su plan, con un tope semanal por aplicación que fija él mismo.

En **Configuración → ChatGPT (suscripción)** tocá **Conectar con ChatGPT**: se abre el navegador de ese mismo equipo, iniciás sesión en OpenAI y aceptás el permiso. Al volver, la sección muestra la cuenta (con el correo enmascarado) y los modelos que tu plan habilita; en el selector de modelos aparecen agrupados como **ChatGPT (plan)**, separados de los de **APIkey · OpenAI** si además tenés una clave cargada. Cada agente elige uno u otro.

Lo que conviene saber:

- HydraOps no ve tu contraseña ni tus conversaciones de ChatGPT: solo recibe un permiso para consultar modelos. Los tokens de acceso quedan en el equipo, junto a las claves (`%APPDATA%\hydraops\chatgpt.json`), y los maneja el key-proxy; nunca van a la base de datos ni al chat.
- El permiso se renueva solo mientras HydraOps se use al menos una vez al mes. Si vence, la sección lo dice y alcanza con volver a conectar.
- El tope semanal lo fijás en ChatGPT → Ajustes → Uso. No hay cargos por token; si se llega al tope, la tarea del agente falla con un aviso claro y podés subir el tope o cambiar el modelo del agente con `/model`.
- Sirve para chat, agentes con sus herramientas, tareas programadas y Telegram. No sirve para generar imágenes, video ni audio: eso sigue necesitando la clave del proveedor.
- Cuando HydraOps corre en otra computadora que el navegador (modo servidor, un mini PC sin pantalla), el inicio de sesión termina en una página que no carga: ChatGPT manda al navegador de vuelta a `http://127.0.0.1:…`, una dirección del equipo donde corre HydraOps, y el navegador la busca en el suyo. Copiá la **dirección completa de esa página** de la barra de direcciones y pegala en la sección, bajo *¿Entraste desde otra computadora?*, y tocá **Terminar el inicio de sesión**. Hay que hacerlo antes de diez minutos, en el mismo intento. Un navegador del mismo equipo (por escritorio remoto, por ejemplo) no necesita nada de esto. Cuando abrís Configuración desde otra computadora, la sección lo avisa antes de empezar, así la página que no carga ya es lo esperado.
- Solo OpenAI permite esto. Anthropic y Google prohíben usar sus suscripciones desde aplicaciones de terceros, así que Claude y Gemini siguen por clave.

Para desconectar, **Desconectar** en la misma sección: se revoca el permiso en OpenAI y se borran los tokens. También podés quitar la aplicación desde los ajustes de ChatGPT.

## Elegir modelo

- **Modelo predeterminado:** en Configuración; se usa cuando un agente no tiene uno propio.
- **Modelo por agente:** en la ficha del agente (vista Agentes). Cada agente puede usar un proveedor distinto.

Los modelos de proveedores sin clave aparecen como "no disponible" hasta que pongas la suya.

## Modelo local

Si tenés un servidor local compatible con OpenAI (llama.cpp, LM Studio, vLLM, Ollama…), se configura con tres variables en el archivo `.env` del proyecto (o del servidor, en modo headless):

```bash
LOCAL_LLM_URL=http://127.0.0.1:8080/v1   # la URL de tu servidor
LOCAL_LLM_KEY=                           # si tu servidor pide clave; si no, vacío
LOCAL_LLM_MODEL=mi-modelo                # el nombre que tu servidor anuncia
```

Viven en el `.env` a propósito y los workers lo releen **en cada tarea**: podés cambiar de servidor o de modelo local sin reiniciar nada. En la lista de modelos, el local aparece con la etiqueta "Local:".

Si tu servidor local soporta visión (un modelo multimodal con su proyector), los agentes también podrán ver las imágenes que adjuntes en el chat.

## LM Studio

LM Studio (0.4.0 o posterior) también se puede configurar como un servidor aparte, al lado del modelo local de arriba, y entonces HydraOps elige y carga sus modelos por vos:

1. En LM Studio, encendé el servidor local (pestaña Developer). Si ahí activaste la autenticación, creá un token de API.
2. En HydraOps, andá a **Configuración → LM Studio**, poné la dirección del servidor (por defecto `http://127.0.0.1:1234`) y el token. Cada uno se guarda al salir de su campo.
3. En la vista **Agentes**, abrí un agente y elegí su modelo del grupo **LM Studio** de la lista. El grupo tiene una sola entrada, con el nombre del modelo en uso (o solo "LM Studio" si todavía no elegiste ninguno). Guardá el agente.
4. Abrí el chat de ese agente: el selector de modelos ya está en su encabezado. Aparece solo en el chat de un agente con LM Studio.

El modelo no se escribe: se elige de la lista de los que LM Studio tiene descargados, en **Configuración → LM Studio** o en el encabezado del chat de un agente que use LM Studio. La lista muestra el tamaño de cada modelo, el contexto máximo que admite (y, en el que está cargado, el que tiene en memoria), si ve imágenes y un aviso en los que no están entrenados para usar herramientas.

Hay un solo modelo en uso para todos los agentes con LM Studio. Al elegir otro, se descarga el modelo de lenguaje que LM Studio tiene en memoria y se carga el nuevo; los modelos de embeddings no se tocan. HydraOps sabe por LM Studio si el modelo elegido ve imágenes, así que no hay nada que configurar para eso.

**Contexto.** LM Studio fija el contexto de un modelo (cuántos tokens puede tener a la vez: las instrucciones, las herramientas, la conversación y su respuesta) cuando lo carga, y si lo decide solo puede elegir uno chico. Una tarea de un agente con herramientas ocupa varios miles de tokens antes de que empiece la conversación, así que 8k le deja poco lugar. En **Configuración → LM Studio → Contexto** elegí con cuántos tokens se cargan los modelos, de 8k a 128k, o dejá **Automático** para que lo decida LM Studio. Más contexto ocupa más memoria. Un modelo que admite menos que el número elegido se carga con su máximo.

Lo que elijas vale desde la próxima carga. Para el modelo que ya está en memoria, tocá **Recargar … con este contexto**, que aparece debajo del ajuste cuando los dos difieren. La lista muestra el contexto de cada modelo cargado, y avisa cuando es menor a 16k.

El modelo local de arriba y LM Studio se pueden usar a la vez, cada uno con sus agentes. Si los dos servidores corren en la misma placa de video, comparten su memoria.

## ¿Qué proveedor uso?

El que ya tengas. Como referencia: Gemini y Groq tienen niveles gratuitos generosos para empezar; OpenRouter da acceso a muchos modelos con una sola clave; Leonardo es específico de generación de imagen; y un modelo local no cuesta nada por tarea, a cambio de tu hardware.
