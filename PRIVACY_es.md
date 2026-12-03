# Política de Privacidad

[English](PRIVACY.md) | **Español**

_Última actualización: 2026-12-03_

> Esta política también está publicada en <https://hydraops.org/es/privacy/>.

HydraOps es software autoalojado que corre por completo en tu propia máquina.
**El proyecto HydraOps no recopila, recibe, almacena ni transmite ninguno de tus
datos.** No hay analítica, no hay telemetría, y no hay ningún servidor del
proyecto con el que tu instalación hable.

## Tus datos se quedan en tu equipo

Todo lo que creás o configurás en HydraOps vive en la computadora donde lo
instalás:

- Los agentes y sus archivos de personalidad, tu perfil de usuario, las tareas y
  el historial de chat, los proyectos, el calendario y los archivos adjuntos se
  guardan en tu carpeta local de datos de la aplicación (`%APPDATA%\HydraOps` en
  Windows, `~/.config/HydraOps` en Linux).
- **Las claves de API y las sesiones de las cuentas que conectás nunca se envían
  al proyecto.** Se guardan cifradas, fuera de los datos de la aplicación, y un
  proxy de credenciales local las pone solo en el momento en que un pedido sale
  de tu máquina hacia el servicio al que pertenecen. Los workers, la base de
  datos y la configuración solo ven un marcador.

El proyecto no tiene acceso a nada de esto. Desinstalar o actualizar HydraOps no
envía nada a ninguna parte.

## Servicios de terceros que vos elegís usar

HydraOps es una herramienta para hablar con modelos de IA y otros servicios.
Cuando lo usás, **tus datos van directamente desde tu máquina a los proveedores
que configures, con tus propias cuentas y claves** — no a través del proyecto:

- **Proveedores de IA / modelos** (por ejemplo OpenAI, Anthropic, Google, Groq,
  xAI, Mistral, DeepSeek, Qwen, Kimi, GLM, MiniMax, OpenRouter, Perplexity,
  Leonardo, o cualquier servidor de modelo local que corras). Si iniciás sesión
  con tu plan de ChatGPT, los pedidos van a OpenAI con esa cuenta. Los prompts,
  adjuntos y contexto que mandás los procesa el proveedor que elijas, bajo **la
  política de privacidad y los términos de ese proveedor**.
- **Cuentas que conectás** (X, Gmail, GitHub, Hugging Face, Civitai, Telegram).
  Lo que tus agentes leen de ellas o mandan por ellas va entre tu máquina y ese
  servicio.
- **Conexiones y add-ons.** Una conexión (un servidor MCP) puede ser un programa
  de tu computadora o un servicio remoto, como Context7 o Exa; uno remoto recibe
  las consultas que le mandan tus agentes. Un add-on puede llamar a los servicios
  que declara su `addon.json`.
- **Pedidos web y de herramientas.** La búsqueda web (DuckDuckGo, o Brave o
  Perplexity si los configurás) y herramientas como leer una URL hacen pedidos
  salientes a las direcciones que vos o tus agentes les indiquen.
- **Catálogos.** Cuando abrís el catálogo de skills, conexiones o add-ons, o
  mirás un repositorio de GitHub para instalar algo de ahí, la aplicación lo
  trae de GitHub.
- **Búsqueda de actualizaciones.** La aplicación le pregunta a GitHub por la
  última versión publicada para poder ofrecer actualizaciones. GitHub recibe el
  pedido de red (incluida tu dirección IP), como con cualquier pedido web, bajo
  la propia política de privacidad de GitHub. No se envía información de cuenta
  ni datos personales, y la búsqueda se puede ignorar o bloquear sin afectar a la
  aplicación.

Como estas conexiones usan tus propias credenciales y van directo a esos
terceros, el trato que le den a tus datos se rige por sus políticas, no por
HydraOps.

## Exposición en red

Por defecto la aplicación escucha solo en tu propia máquina (`127.0.0.1`) y no es
alcanzable desde otros equipos. Abrirla a tu red local es opcional y exige que
definas un token de acceso. Mirá la [Política de seguridad](SECURITY_es.md) para
los detalles.

## Cambios en esta política

Si esta política cambia, la versión actualizada se publica en este repositorio
con una fecha nueva arriba.

## Contacto

Preguntas sobre privacidad: **hi@hydraops.org**. Problemas de seguridad:
**security@hydraops.org** (mirá [SECURITY_es.md](SECURITY_es.md)).
