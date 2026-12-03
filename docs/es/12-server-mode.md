# Modo servidor

El modo servidor es tener HydraOps encendido 24/7 en una máquina sin pantalla —un mini PC en casa, un viejo portátil— y usarlo desde el navegador de cualquier equipo de tu red. También es lo que hace que las [tareas programadas](./10-scheduled-tasks.md) corran siempre.

## Arrancar la pila

Con el proyecto [instalado desde el código](./02-installation.md):

```bash
pnpm serve
```

Un solo comando levanta NATS y los ocho servicios, sin ventana. Aplica las migraciones y siembra la base de datos él solo, espera la salud de cada fase, reinicia lo que se caiga, y con Ctrl+C para la pila entera. Los logs salen por consola con prefijo por servicio.

Con eso ya tenés la aplicación en `http://127.0.0.1:3000` — pero solo desde esa máquina.

## Abrirlo a tu red local

Una línea en el `.env`:

```bash
HYDRA_HOST=0.0.0.0
```

Reiniciá `pnpm serve`. La primera vez, HydraOps ve que no hay token, **genera un `HYDRA_AUTH_TOKEN` largo y aleatorio, lo guarda en el `.env`** y lo imprime una vez en la salida, junto a las URLs de red (`http://192.168.x.x:3000`). También aparece en **Config → Acceso por red** en el propio servidor (nunca a otro equipo), con botones para mostrarlo y copiarlo. Si preferís tu propio token, poné `HYDRA_AUTH_TOKEN=...` en el `.env` antes de reiniciar y se usa tal cual.

Desde otro equipo, el navegador te pedirá el token una vez (pantalla de login) y quedará una sesión de 30 días; "Cerrar sesión" está en la vista Perfil.

![La pantalla de login que ve otro equipo de la red](../img/es/login.png)

**Llegar por un nombre.** La API responde solo a los nombres por los que de verdad se la alcanza: una dirección IP, `localhost` y el nombre de la propia máquina funcionan sin configurar nada. Si llegás a HydraOps por un nombre DNS (el dominio de un proxy inverso, el nombre MagicDNS de Tailscale), ponelo en el `.env`, varios separados por comas:

```bash
HYDRA_PUBLIC_HOST=hydra.casa, hydraops.ejemplo.net
```

A cualquier otro nombre le contesta `421` y deja una línea en el log diciendo qué nombre rechazó. Es lo que impide que una web abierta en tu navegador use la API a través de un dominio propio apuntado a `127.0.0.1` (DNS rebinding); ver [Seguridad](./13-security.md).

Las conexiones desde la propia máquina del servidor nunca necesitan token. Si el token no se puede guardar (el `.env` es de solo lectura), la API se niega a abrirse a la red y se queda en `127.0.0.1`.

**El almacén de claves en un servidor.** Las claves de API y los tokens se guardan cifrados; en un escritorio la clave que los abre vive en el llavero del sistema, que un servidor sin escritorio no tiene. Poné una frase larga en el `.env` del servicio antes de cargar ninguna clave:

```
HYDRA_KEYSTORE_PASSPHRASE=<una frase larga y aleatoria>
```

La clave se deriva de ella en cada arranque y nunca se escribe en disco; si perdés la frase, hay que volver a cargar las claves. Sin ella, HydraOps recurre a un archivo `master.key` junto al almacén (legible solo por el usuario del servicio) y lo avisa en Configuración — eso solo frena a otros usuarios de la misma máquina. Ver [Seguridad](./13-security.md).

### `0.0.0.0` o una dirección concreta

`0.0.0.0` significa "escuchar en todas las interfaces de red": el cable y el Wi-Fi, o sea cualquier dispositivo que pueda llegar a la máquina. Detrás del router de casa eso es tu red local, y está bien. Dos cosas a tener en cuenta:

- El token viaja en claro por HTTP: vale para la red de tu casa, **no** para abrir el puerto a internet ni para un Wi-Fi compartido.
- Para entrar desde fuera de casa, no abras el puerto en el router. La forma segura más simple es **Tailscale** (una red privada gratuita entre tus dispositivos): instalalo en el servidor y en el celular, y poné en `HYDRA_HOST` la dirección de Tailscale del servidor (`100.x.y.z`, la muestra `tailscale ip -4`) en lugar de `0.0.0.0`. Así HydraOps escucha solo en esa red privada cifrada —invisible para tu LAN y para internet— y entrás desde cualquier lado con `http://100.x.y.z:3000`. La alternativa es HTTPS con un proxy inverso y certificado; con proxy delante, agregá `HYDRA_AUTH_STRICT=1` al `.env`.

## Arrancar solo al encender (Linux, systemd)

En el repositorio hay una unidad lista: [`deploy/hydraops.service`](../../deploy/hydraops.service), con las instrucciones de instalación en sus comentarios. En resumen:

```bash
mkdir -p ~/.cache ~/.local/share ~/.npm ~/.config/comfy-cli ~/.config/HydraOps   # las carpetas que la unidad deja escribir al servicio (crealas antes: una que falte queda en solo lectura)
sudo cp deploy/hydraops.service /etc/systemd/system/
# editá User=, WorkingDirectory=, ExecStart=, Environment=PATH y ReadWritePaths= a tu usuario y tu ruta
sudo systemctl daemon-reload
sudo systemctl enable --now hydraops
```

La unidad corre la pila con el home en solo lectura, salvo el clon, el almacén de claves y las cachés de `uvx` y `npx`, que es lo que arranca las conexiones (servidores MCP) y guarda su código; y pone `~/.local/bin`, donde `uv` se instala, en el `PATH` del servicio. Una unidad instalada antes de 0.1.59 no tiene ninguna de las dos cosas: sin ellas una conexión como BlenderLab nunca arranca bajo el servicio (desde una terminal sí). Agregá la línea `Environment=PATH=` y las `ReadWritePaths=` extra del `deploy/hydraops.service` actual, y luego `sudo systemctl daemon-reload && sudo systemctl restart hydraops`. La conexión ComfyUI necesita una de esas líneas más (`~/.config/comfy-cli`, donde comfy-cli anota los trabajos que envía; en la unidad desde 0.1.66): sin ella el flujo sí arranca en ComfyUI, pero la herramienta devuelve un error y el agente nunca se entera del id del trabajo. Y actualizar desde la aplicación necesita `~/.config/HydraOps`, donde van las copias de la instalación (en la unidad desde 0.1.69): sin ella la actualización se frena en «no se pudo hacer la copia previa de tu instalación».

**Las carpetas con tu código.** [Proyectos](./16-projects.md) y las [herramientas de Git](./09-tools.md#git-commits-ramas-y-envíos-a-github) escriben en las carpetas de tu propio código: la rama del agente se registra en el repositorio que está ahí, las notas del proyecto son un archivo de esa carpeta, y aceptar un cambio escribe sus archivos. Con esta unidad esas carpetas son de solo lectura hasta que las listes. Agregá una línea por cada carpeta de proyecto, o una para la carpeta donde los guardás todos, y reiniciá:

```
ReadWritePaths=/home/tu-usuario/proyectos
```

**Comandos en los proyectos.** Un comando que aprobás en un proyecto ([Proyectos → Comandos](./16-projects.md#comandos)) corre con el usuario de la unidad y dentro de los límites de la unidad: puede escribir solo donde la unidad puede (las carpetas de arriba), y encuentra los programas en el `PATH` de la unidad. Una herramienta instalada en otro lugar hay que agregarla a `Environment=PATH`. Un [servidor](./16-projects.md#servidores) que inicia el agente también vive dentro de la unidad: se detiene cuando el servicio se detiene o se reinicia, y su dirección está en la máquina del servidor (`localhost` ahí), así que para abrirlo desde otra computadora hay que iniciarlo en una dirección que tu red alcance.

```
sudo systemctl daemon-reload && sudo systemctl restart hydraops
```

La carpeta tiene que existir antes de que arranque el servicio, y si más adelante la borrás y la creás de nuevo, reiniciá el servicio. Sin la línea, la pestaña de un proyecto dice que HydraOps no puede escribir en la carpeta, y las herramientas de Git responden «Read-only file system».

Los logs de todos los servicios acaban en el journal: `journalctl -u hydraops -f`. Parar con `systemctl stop hydraops` hace un apagado limpio de la pila entera.

## Actualizar un servidor

El botón **Actualizar** de la vista Sistema también funciona en modo servidor: descarga la release, recompila y después el supervisor cede el lugar a uno nuevo para que el código nuevo corra en todas partes (bajo systemd sale con código 3 y la unidad lo vuelve a arrancar; con un `pnpm serve` a mano arranca un supervisor nuevo en el mismo lugar). Una unidad instalada antes de 0.1.59 también lo reinicia, pero registra esa salida como fallo: agregá `SuccessExitStatus=3` y `RestartForceExitStatus=3` bajo `[Service]` (como trae el `deploy/hydraops.service` actual) y ejecutá `sudo systemctl daemon-reload` para que quede limpio. A mano:

```bash
sudo systemctl stop hydraops      # o Ctrl+C si lo arrancaste con pnpm serve
git pull
pnpm install
pnpm build && pnpm --filter ui build
sudo systemctl start hydraops     # o pnpm serve de nuevo
```

Más detalle en [Instalación → Actualizar](./02-installation.md).
