# Instalación

## Opción A — instalador de Windows

1. Descargá el `HydraOps-x.y.z-setup.exe` de la página de *Releases* del repositorio.
2. Ejecutalo y elegí la carpeta de instalación. No necesita Node, ni pnpm, ni nada más: todo va dentro.
3. Abrí HydraOps desde el menú de inicio. Arranca sin agentes: el primero lo creás desde la vista Agentes (ver [Primeros pasos](./03-first-steps.md)).

Tus datos van a `%APPDATA%\HydraOps` y tus claves de API a `%APPDATA%\hydraops\keys.json`, fuera de la carpeta de instalación: actualizar la aplicación no borra nada tuyo.

La aplicación instalada comprueba sola si hay versión nueva (al arrancar y cada seis horas) y la descarga en segundo plano: la barra lateral muestra la descarga bajo la línea de versión y después ofrece **Reiniciar e instalar**. No se aplica nada hasta que lo pulses: ahí HydraOps hace una copia de tu instalación (queda en **Sistema → Copias de seguridad**, marcada *antes de actualizar*) y se reinicia para instalar. Cerrar la aplicación no instala la versión descargada; el botón sigue ahí la próxima vez que la abras. Un clic en la línea de versión vuelve a comprobar al momento.

### La bandeja del sistema y el arranque con Windows

Cerrar la ventana con la **X no apaga HydraOps**: la ventana se oculta y queda un icono en la bandeja del sistema, junto al reloj, mientras los agentes, las tareas programadas y el bot de Telegram siguen trabajando. Un clic en el icono vuelve a abrir la ventana; **Salir**, en su menú, apaga todo de verdad.

En **Config → Escritorio** podés cambiar ese comportamiento y activar **Iniciar con Windows** (y, si querés, **Empezar en la bandeja**, sin abrir la ventana): así el PC arranca y HydraOps ya está en marcha. Es lo que conviene en una máquina dedicada 24/7. Windows lo lista en Configuración → Aplicaciones → Inicio, donde también se puede apagar.

Cada cierre queda anotado con su motivo en `%APPDATA%\HydraOps\shell\logs\shell.log` (la X, Salir, cierre de sesión…), por si algún día parece que "desapareció".

## Opción B — desde el código (Windows, Linux, macOS)

Requisitos:

- **Node 20 o superior**
- **pnpm 9** (`corepack enable` lo activa si tenés Node)
- El binario de **nats-server** — **imprescindible**: es el bus de mensajes que conecta la API con los agentes; sin él los *workers* no arrancan y las tareas se quedan sin responder. Instalalo según tu sistema (elegí la última versión en las [releases de nats-server](https://github.com/nats-io/nats-server/releases)):
  - **Debian / Ubuntu (y derivados):** descargá el paquete **`.deb`** de tu arquitectura — `nats-server-vX.Y.Z-amd64.deb` para un PC de 64 bits, `-arm64.deb` para ARM (Raspberry Pi, etc.). Instalalo con **doble clic** (se abre el gestor de software del sistema) o desde la terminal:

    ```bash
    sudo dpkg -i nats-server-*-amd64.deb
    # o, si preferís apt (resuelve dependencias) — ojo al ./ :
    sudo apt install ./nats-server-*-amd64.deb
    ```

    (`apt install nats` a secas NO funciona: `nats-server` no está en los repos de apt.)

  - **Fedora / RHEL / openSUSE:** descargá el **`.rpm`** equivalente (`nats-server-vX.Y.Z-amd64.rpm`) y hacé **doble clic**, o `sudo rpm -i nats-server-*-amd64.rpm`.
  - **macOS:** `brew install nats-server`.
  - **Windows:** `choco install nats-server` (o usá directamente el instalador `.exe` de la Opción A, que ya lo trae dentro).
  - **Alternativa universal (cualquier sistema):** descargá el binario comprimido (`.tar.gz` / `.zip`), y dejalo en el `PATH`, en una carpeta `nats/` dentro del repositorio, o apuntalo con `NATS_SERVER_BIN` en el `.env`.

  Para comprobar que quedó bien instalado: `nats-server --version`.

```bash
git clone https://github.com/TraX22/HydraOps.git
cd HydraOps
pnpm install
cp .env.example .env
```

Y para arrancar (compila paquetes + interfaz por vos, así que tras un `git pull` no hay que recordar ningún build aparte):

```bash
pnpm serve
```

Eso levanta la pila entera y deja la aplicación en `http://127.0.0.1:3000`. La salida del comando te dirá las URLs exactas. Para dejarla corriendo 24/7 o abrirla a tu red local, seguí en [Modo servidor](./12-server-mode.md).

En Windows también podés usar la ventana de escritorio desde el código con `pnpm desktop`.

**Tus datos viven en el clon.** Al correr desde el código, los agentes, los chats (la base de datos), las skills, las subidas y la configuración se guardan en la propia carpeta del repositorio (`agents/`, `db.sqlite3`, `skills/`, `storage/`, `.env`; git los ignora a todos). Actualizar es siempre `git pull`, como se explica más abajo; nunca borres la carpeta para volver a clonar y "reinstalar", porque se lleva los datos. Si necesitás tocar la carpeta, hacé antes una copia desde **Sistema → Copias de seguridad**: las copias se guardan fuera de ella (ver [Estadísticas y Sistema](./11-stats-system.md#copias-de-seguridad)).

### Actualizar (Linux, macOS y Windows desde el código)

Hay dos formas; las dos conservan tus datos (agentes, base de datos, adjuntos y claves viven fuera del código).

**Desde la aplicación.** Cuando hay una versión nueva, la barra lateral muestra **Actualizar a x.y.z** sobre la línea de versión, en todas las vistas (y un enlace a lo que trae la release). Al pulsarlo, HydraOps hace `git pull` de la última release, recompila y reinicia sus servicios solo, mostrando el paso en curso en ese mismo bloque; la interfaz se recarga al terminar. Si un paso falla, el bloque lo dice y **Sistema** conserva el registro completo. Solo funciona si la instalación es un clon de git sin cambios locales sin guardar (si los hay, te lo dice). Antes se hace una copia de tus datos: si la versión nueva te da problemas, podés volver al estado anterior desde **Sistema → Copias de seguridad**.

**A mano**, desde la carpeta del repositorio:

```bash
git pull
pnpm install      # solo hace falta si cambiaron las dependencias; no cuesta nada ejecutarlo siempre
pnpm serve        # compila paquetes e interfaz y arranca; aplica las migraciones de la base de datos antes de levantar nada
```

Si la pila estaba corriendo, parala antes (Ctrl+C, o `systemctl stop hydraops` si la dejaste como servicio; ver [Modo servidor](./12-server-mode.md)). Para saber qué versión tenés: aparece abajo del menú lateral, y `git describe --tags` en la terminal.

**Si `git pull` dice que las ramas han divergido** ("Necesita especificar cómo reconciliar las ramas divergentes"): la historia del repositorio se reescribió en septiembre de 2026, y un clon anterior ya no comparte esos commits con GitHub. No es un conflicto de código. Alineá tu copia con la de GitHub:

```bash
git status                      # si muestra archivos modificados que quieras conservar, guárdalos aparte
git fetch origin
git reset --hard origin/main
```

Esto solo reescribe el código versionado: tu base de datos, `storage/`, `.env`, tus agentes y tu perfil están fuera de git y no se tocan. Luego seguí con `pnpm install` y `pnpm serve`.

## Después de instalar

Seguí con [Primeros pasos](./03-first-steps.md): configurar una clave de API (o un modelo local) y crear tu primer agente.
