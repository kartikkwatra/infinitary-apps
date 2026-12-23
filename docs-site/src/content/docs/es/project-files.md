---
source:
  start:
    "387883508b51896f"
  "#the-folder":
    "4fecfc4814f6a428"
  "#settings":
    "410f90d783108b00"
  "#automations":
    "1138c603a2a9f618"
  "#runbooks":
    "d998c3272bc3872e"
  "#panels":
    "7966bc843c8f83d6"
  "#when-a-change-takes-effect":
    "835bd4a6d485728e"
  "#what-stays-in-settings":
    "7f09783d1a143859"
  "#run-waiting-tests-on-github":
    "35ba2603034264fa"
  "#when-a-file-has-a-problem":
    "a0f7f73d81d41b2d"
  "#check-a-file-as-you-write-it":
    "1297348a4b43dce5"
  "#next":
    "d3a924d5333736bd"
title: Archivos del proyecto
description: Guarda las automatizaciones, los manuales, los paneles y algunos ajustes de un repositorio junto a su código, en una carpeta .infinitary, para que todos los que trabajan en él los compartan.
---

Un repositorio puede guardar algunos de sus propios ajustes, sus automatizaciones, sus manuales y sus paneles junto a su código, en una carpeta `.infinitary` en su raíz.
Todos los que añaden el repositorio a Infinitary comparten entonces sus ajustes, automatizaciones, manuales y paneles, y un cambio en ellos se revisa y se fusiona como cualquier otro cambio.
Infinitary lee la carpeta solo de la rama predeterminada del repositorio, así que una edición en otra rama, o una aún sin confirmar, no cambia nada.
Un archivo puede describir un ajuste, una automatización, un manual o un panel, pero nunca aprobar nada por ti: una automatización, un manual o un panel nuevos esperan a que los actives.

## La carpeta {#the-folder}

```
.infinitary/
  settings.json
  github-runs.json
  rules/
    weekly-tidy.json
    weekly-tidy.md
  runbooks/
    release/
      runbook.json
      firstmate.md
  panels/
    deploys/
      manifest.json
      panel.tsx
```

- `settings.json` fija los ajustes propios del repositorio.
- `github-runs.json` enumera las pruebas que pueden ir a GitHub mientras esperan a este ordenador.
- Cada automatización es un par de archivos en `rules`: un archivo `.json` con su nombre y cuándo se ejecuta, y un archivo `.md` con su indicación.
- Cada carpeta en `runbooks` es un manual del proyecto.
- Cada carpeta en `panels` es un panel del proyecto.

Infinitary no lee ningún otro archivo de la carpeta, y nombra cualquier otro archivo que encuentre allí en la página del proyecto.
Cada archivo es opcional, y cada archivo fuera de `runbooks` y `panels` contiene como mucho 64 KB de texto.

## Ajustes {#settings}

`settings.json` puede fijar cuatro de los ajustes de la página de un proyecto en **Configuración → Proyectos**.
Cada uno es opcional:

```json
{
  "$schema": "https://docs.getinfinitary.com/schemas/project-settings.schema.json",
  "scope": "The website and its blog.",
  "rigor": "reviewed",
  "requireChecks": true,
  "workingBranch": "staging"
}
```

- `scope` es el **Alcance** del proyecto: qué trabajo le corresponde, tal como lo lee tu primer oficial, en como mucho 4.000 caracteres.
- `rigor` es su **Cuidado**: `quick`, `standard` o `reviewed`, para **Rápido**, **Predeterminado** o **Cuidadoso**.
  Las tareas nuevas del proyecto empiezan con este cuidado.
- `requireChecks` es **Exigir comprobaciones en las solicitudes de incorporación de cambios**.
  `false` indica que el repositorio no ejecuta comprobaciones en sus solicitudes de incorporación de cambios, así que sus cambios se fusionan sin esperar comprobaciones.
- `workingBranch` es su **Rama de trabajo**: la rama de la que parte el trabajo nuevo y a la que va.
  El propio archivo se sigue leyendo de la rama predeterminada.

Un ajuste que el archivo nombra aparece en la página del proyecto con el archivo y la versión de la que viene, y solo cambia en el archivo.
Un ajuste que el archivo omite sigue siendo tuyo para cambiarlo en Configuración, y quitar un ajuste del archivo devuelve el valor que guardó Configuración.
En un proyecto de varios repositorios, el archivo de cada repositorio fija solo los ajustes de ese repositorio.

## Automatizaciones {#automations}

Cada automatización son dos archivos con el mismo nombre, su clave: letras minúsculas y números en palabras unidas por guiones, como `weekly-tidy`, de como mucho 64 caracteres.

`rules/weekly-tidy.json` da su nombre, de como mucho 80 caracteres, y cuándo se ejecuta:

```json
{
  "$schema": "https://docs.getinfinitary.com/schemas/project-rule.schema.json",
  "name": "Weekly tidy",
  "when": {
    "kind": "weekly",
    "days": ["monday"],
    "times": ["09:00"],
    "timeZone": "Europe/Berlin"
  }
}
```

`rules/weekly-tidy.md` es su indicación, tal como la recibe tu primer oficial:

```md
List the tasks in this project that waited over a week.
Say which ones to drop.
```

`when` admite uno de cuatro tipos, los mismos horarios que ofrece **Configuración** salvo **Cuando pasa algo**:

| Tipo | Campos | Ejemplo |
| --- | --- | --- |
| `every` | `minutes`, al menos 15 | `{ "kind": "every", "minutes": 60 }` |
| `daily` | `times`, y un `timeZone` opcional | `{ "kind": "daily", "times": ["09:00", "17:30"] }` |
| `weekly` | `days`, `times`, y un `timeZone` opcional | `{ "kind": "weekly", "days": ["monday", "thursday"], "times": ["08:00"] }` |
| `once` | `at`, una fecha y hora con su desfase | `{ "kind": "once", "at": "2027-03-01T09:00:00+01:00" }` |

- Las horas van en formato de 24 horas, como `"17:30"`, y dos horas de un mismo día están separadas al menos 15 minutos.
- Los días se escriben en inglés y en minúsculas, de `"sunday"` a `"saturday"`.
- `timeZone` es un nombre como `"America/New_York"`.
  Sin él, una automatización diaria o semanal se ejecuta en la zona horaria de la computadora donde vive tu primer oficial.

Infinitary muestra cada automatización en **Configuración → Automatización** con el archivo y la versión de la que viene.
Una nueva empieza como borrador y solo se ejecuta cuando la activas, como cualquier automatización (consulta [Activarla](/es/automation/#turn-it-on)).
**Configuración** muestra su nombre, sus horas y su indicación pero no los edita: cambia sus archivos en su lugar.
Puedes seguir pausándola y reanudándola.
Para eliminarla, quita los dos archivos de la rama predeterminada.

## Manuales {#runbooks}

Cada carpeta en `runbooks`, como `runbooks/release/`, es un manual para el proyecto en el que está el repositorio.
Se escribe como cualquier manual que haces tú (consulta [Crea los tuyos](/es/runbooks/#make-your-own)): un `runbook.json` cuyo `id` es el nombre de la carpeta, y los archivos que nombra.
Una carpeta de manual contiene como mucho 400 archivos y 8 MB.
Un repositorio aporta como mucho 20 manuales.

Un manual de un repositorio guía solo a su propio proyecto, así que su `runbook.json` no puede nombrar `wakes`, `offers`, `startsOff`, `projects` ni `naming`.
Puede nombrar un manual incluido en `replaces`: mientras el tuyo está activo, ese manual incluido no guía a nadie en este proyecto, y sigue guiando tus otros proyectos.
Los paneles que nombra se muestran en este proyecto mientras el manual está activo, y su tarjeta dice qué lee y qué hace cada uno.

Un manual nuevo llega desactivado y no guía a nadie.
Actívalo en **Configuración → Manuales**, en **De tus proyectos**, y elige **Agregar** en la tarjeta que nombra el repositorio, la versión, a qué llega y cualquier manual incluido que desactiva.
Infinitary guarda una copia de esa versión, y solo la copia guía a alguien: a tu primer oficial y a la tripulación de las tareas de este proyecto.

## Paneles {#panels}

Cada carpeta en `panels`, como `panels/deploys/`, es un panel para el proyecto en el que está el repositorio.
Contiene un `manifest.json` y un `panel.tsx`, como cualquier panel agregado, sin `name` ni `version`, ya que el repositorio es su autor y cada confirmación una versión.
Una carpeta de panel no puede contener un `server.ts`: un panel de un proyecto no ejecuta código propio en Infinitary, y la carpeta se nombra en la página del proyecto.
Un repositorio aporta como mucho 20 paneles, y el nombre de una carpeta son palabras en minúsculas unidas por guiones.

Un panel nuevo llega desactivado y no se muestra en ningún sitio.
Actívalo en **Configuración → Paneles**, en **De tus proyectos**, y elige **Agregar** en la tarjeta que nombra el repositorio, la versión y qué lee el panel, a qué servicios llega, si mueve tareas y qué ajustes cambia.
Infinitary guarda una copia de esa versión, la muestra solo en este proyecto y conserva lo que aceptaste.
Consulta [Paneles de tus proyectos](/es/panels/#panels-from-your-projects) para ver cómo se muestra.

## Cuándo surte efecto un cambio {#when-a-change-takes-effect}

- Un cambio que fusionó Infinitary surte efecto en cuanto está en la rama predeterminada, tanto si pulsaste su tarjeta de fusión como si se fusionó solo, según lo permitan los ajustes de tu proyecto o una directriz.
  Si llega a la rama predeterminada desde tu rama de trabajo en una sola confirmación combinada, espera a **Aplicar** en su lugar.
  También espera a **Aplicar** si el servicio del proyecto fusionó un envío hecho después de aprobarse la fusión.
- Cualquier otro cambio espera, como uno que fusionó otra persona fuera de Infinitary, o uno enviado directamente a la rama predeterminada.
  La página del proyecto, o la de la automatización, muestra **Antes**, **Después** y **Aplicar**, y conserva lo que aprobaste hasta que eliges **Aplicar**.
- Cuando añades un repositorio cuya carpeta ya fija algo, sus ajustes esperan a **Aplicar**, sus automatizaciones llegan como borradores y sus manuales llegan desactivados.
- Un manual sigue la misma regla: un cambio que te espera muestra cada archivo cambiado en **De tus proyectos** en **Configuración → Manuales**, con **Antes**, **Después** y **Aplicar**, y la versión que agregaste sigue guiando hasta que eliges **Aplicar**.
- Un panel sigue la misma regla, siempre que la nueva versión no lea ni haga más de lo que aceptaste.
  Una versión que pide más nunca surte efecto por una fusión: la versión que agregaste se sigue mostrando, su punto dice que una versión más nueva pide más, y **Permitir** ahí o en **Configuración → Paneles** vuelve a mostrar la tarjeta.
- Mover un repositorio a otro proyecto desactiva allí sus manuales y paneles hasta que los vuelvas a agregar, y quitar el repositorio los detiene de inmediato y borra los datos guardados de sus paneles.

Antes de fusionar un cambio en la carpeta, su tarjeta de fusión dice qué hace la fusión, como «Al fusionar, el cuidado de este repositorio pasa a Cuidadoso.»

## Lo que se queda en Configuración {#what-stays-in-settings}

Un archivo nunca puede activar una automatización, aprobar trabajo ni ampliar lo que alguien puede hacer.
Las etiquetas, **Adónde van los cambios**, **Preguntar antes de fusionar**, **Tarjetas de decisión**, el límite de coste, los secretos y la computadora en la que se ejecuta un proyecto se quedan en Configuración.
Un archivo que nombra uno de ellos no se usa, y la página del proyecto nombra el ajuste que intentó fijar.

## Ejecutar en GitHub las pruebas en espera {#run-waiting-tests-on-github}

Tu ordenador solo ejecuta cierta cantidad a la vez, así que una prueba puede esperar un rato en la cola.
`github-runs.json` enumera las pruebas que pueden ir a GitHub en su lugar:
Cada entrada contiene el comando exacto que espera en la cola, así que enumera el comando interior cuando tu script pide su propio sitio.

```json
{
  "$schema": "https://docs.getinfinitary.com/schemas/project-github-runs.schema.json",
  "version": 1,
  "sources": ["src", "tests"],
  "runs": [{ "name": "unit", "argv": ["scripts/test.sh", "unit"] }]
}
```

Una prueba enumerada de un miembro de la tripulación que lleve 2 minutos esperando va a GitHub cuando el modelo de decisión considera que el resultado llegaría antes desde allí.
La tarea muestra entonces **Ejecutándose en GitHub**, y el miembro de la tripulación recibe el registro, los archivos de resultados y el código de salida como si la prueba se hubiera ejecutado aquí.
Solo funciona con un repositorio privado de GitHub, hasta 1.500 minutos de GitHub al mes.
Los archivos nuevos sin confirmar solo acompañan a la prueba desde las carpetas de `sources`; los archivos ignorados, nunca.
Un archivo nuevo en cualquier otro lugar deja la prueba aquí, y el comando en espera lo nombra.
Si GitHub sigue sin responder o no se puede leer su resultado, la prueba vuelve a su puesto en la cola.
Añade a tu rama predeterminada un workflow que puedas iniciar a mano (`workflow_dispatch`), que mencione `.infinitary/github-runs.json` y que suba un artefacto con el código de salida de las pruebas en `exit-code.txt`.
Desactiva **Ejecutar en GitHub las pruebas en espera** en **Configuración → Inteligencia** para que todas las pruebas se queden aquí.

## Cuando un archivo tiene un problema {#when-a-file-has-a-problem}

Un archivo que Infinitary no puede usar, como uno que no es JSON válido, nombra un ajuste que no conoce, tiene un archivo de automatización sin su pareja, tiene una indicación vacía o se ejecuta más a menudo que cada 15 minutos, aparece en la página del proyecto en **Configuración → Proyectos**, con la versión que leyó Infinitary.
Tu primer oficial también te lo dice en una nota, una vez por cada versión con un problema.
Un problema retiene solo su propio archivo: una automatización conserva su última versión aplicada, los ajustes conservan la suya y todo lo demás de la carpeta sigue aplicándose.

## Comprobar un archivo mientras lo escribes {#check-a-file-as-you-write-it}

Un editor que entiende JSON Schema, como Visual Studio Code, comprueba un archivo y sugiere sus campos cuando el archivo nombra su esquema en `$schema`:

- `https://docs.getinfinitary.com/schemas/project-settings.schema.json` para `settings.json`
- `https://docs.getinfinitary.com/schemas/project-github-runs.schema.json` para `github-runs.json`
- `https://docs.getinfinitary.com/schemas/project-rule.schema.json` para el archivo `.json` de cada automatización
- `https://docs.getinfinitary.com/schemas/project-runbook.schema.json` para el `runbook.json` de cada manual

## Siguiente {#next}

- [Proyectos](/es/projects/): añade un proyecto y elige cómo se fusionan sus cambios.
- [Automatización](/es/automation/): ejecuta una indicación según un horario.
