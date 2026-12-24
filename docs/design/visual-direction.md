# Dirección visual de la SPA: «Lápiz y tinta»

> El porqué del aspecto de `web/` y de cada pantalla. Los valores exactos y las reglas de cada componente están en `DESIGN.md`; cómo se expresan en el tema, en `tokens.md`. `prototype/` es el punto de partida, no la referencia: manda la aplicación (D207).

## Decisiones de partida

| Eje | Decisión |
|---|---|
| Territorio | **Libro de obra**: Forge es el cuaderno de ingeniería del equipo, no un dashboard. El dibujo como protagonista y anotaciones junto a lo que comentan. |
| Relato | La app cuenta las tres preguntas de D88 (saber, entender, mejorar) a través de la **issue**, la unidad de trabajo. La navegación sigue ese relato (D95). |
| Marca | Identidad propia (sin la guía corporativa de Hiberus). |
| Elemento común | **El trazo de la issue**: cada issue dibujada sobre un calendario, con sus sesiones y sus hitos. Se repite en Tu trabajo, Issues, la ficha y Equipo. |
| Momento orquestado | Confirmar el día en Horas y cerrar el mes: las cifras pasan de provisionales a confirmadas. No hay más animaciones orquestadas. |
| Comodidad | Las mismas piezas en todas las pantallas y una sola anatomía, salvo en Primeros pasos (D207, D221). Filas de dos líneas llenas de datos, con las explicaciones aparte (D208), y un marco que no se mueve al navegar (D209). |
| Modo de color | Claro y oscuro al mismo nivel; sigue al sistema, o lo que elija la persona en su menú (D210). |

## Idea central

Lo que aún no está confirmado se ve **a lápiz** y lo confirmado se ve **en tinta**. Confirmar el día es pasar el lápiz a tinta; cerrar el mes, pasar a tinta todo el mes. La metáfora codifica la naturaleza de cada cifra (provisional, estimada, cerrada) sin llenar la pantalla de badges. Las notas que leen un dato van escritas a mano, en el detalle de lo que comentan.

La metáfora es **solo visual**. Los textos de la interfaz nunca dicen «a lápiz», «en tinta» ni «entintar»: usan el vocabulario del dominio, **sin confirmar / confirmado** para el día (lo que hace la persona en Horas) y **provisional / definitivo** para las cifras del mes (abierto / cerrado). Por ejemplo: «Falta confirmar el 17», «Se quedan como están, sin horas en Redmine», «Cerrado y listo para enviar».

Cada pantalla **empieza por su conclusión**: el `h1` es el hallazgo, con cifras («Entregaste 3 issues por 68,30 €»). La entradilla solo existe si dice algo que no está debajo. Las pruebas van después. El nombre de la pantalla ya está en el menú; la barra de la página dice el periodo o la miga.

## Color

El papel es el de cálculo de ingeniería (verde grisáceo pálido). El modo oscuro es el **plano azul**: la misma hoja de noche.

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `paper` | `#ECF0E8` | `#141A29` | Fondo |
| `sheet` | `#F8FAF6` | `#1B2335` | Hojas; capas por tono, sin sombras |
| `ink` | `#1C2541` | `#E4E9E0` | Texto y cifras confirmadas o cerradas |
| `graphite` | `#5E6672` | `#9AA3B2` | Lo provisional y lo secundario: sugerencias, notas |
| `red-pencil` | `#B23A2A` | `#F08A72` | Lo pendiente, lo erróneo y los umbrales de aviso (abajo) |
| `highlighter` | `#E9DD62` | `rgba(217,204,90,.38)` | «Hoy», selección, elemento activo |
| `rule` | `#D3DACD` | `#2C3650` | Pautas y bordes |

- Contraste AA (≥ 4,5:1) en todo el texto y en ambos modos; lo mide `make audit` en cada pantalla.
- Solo dos colores con significado: lápiz rojo y subrayador. Los gráficos se hacen con tonos de la tinta, nunca con un color por categoría (tampoco el rojo).
- **El rojo marca solo lo que pide acción o se sale de lo normal**, y siempre con un umbral fijo:
  - pendiente o error: días sin confirmar, consumos «sin tarea», modelos sin decidir, dispositivos sin conexión, herramientas sin telemetría o con llamadas que faltan (D104), campos inválidos;
  - sesiones con contexto alto (3 o más llamadas por encima del 70 %, D106) y el CI en rojo en el trazo;
  - una issue por encima de 2× lo normal de su tipo («3,2×») y, en la ficha, cada medida que se sale de lo normal (`11-insights.md` § 3);
  - en Proyectos, la IA por hora más de un 30 % sobre la media del área;
  - en Equipo, subidas ≥ 25 % frente al periodo anterior, reaperturas o CI en rojo ≥ 10 %, y en «Feature por persona» un coste mediano > 1,25× el del equipo o 5 o más sesiones con contexto alto.
- Las notas que leen un dato van en grafito, aunque hablen de algo marcado en rojo: si todo es alarma, nada lo es. Gastar no es un error: el gasto del mes nunca va en rojo.

## Tipografía

Una sola familia: **Recursive** (OFL, variable, autoalojada). Sus ejes hacen el trabajo que en otros sitios hacen varias fuentes:

- **Linear** (`CASL 0`) para la interfaz y las cifras confirmadas.
- **Casual** (`CASL 1`) para las cifras provisionales: horas sugeridas, el coste de una issue en curso.
- **Casual, cursiva e inclinada** (`handwritten`) solo para la nota de la ficha, sin caja ni etiqueta; en una lista, la nota va tras un icono (`Hint`).
- Los títulos van en Linear y en tinta: su letra no cambia con el estado. Al confirmar, las cifras pasan de Casual y grafito a Linear y tinta.
- La escala es corta y de herramienta, no de portada, y con un tamaño por papel: el titular mide lo mismo sea largo o corto.

## Superficies y jerarquía

Tres planos y nada más: **papel** (menú, cabecera y filtros), **hojas** (cada objeto de datos, en la suya) y **filas** dentro de la hoja. Nunca una hoja dentro de otra.

- Los mismos 20 px entre todos los bloques. El ritmo lo da la repetición, no medidas distintas en cada pantalla.
- A la derecha va solo lo que acompaña a lo principal (el mes, el gasto, lo normal, el servidor), y sigue a la vista al desplazarse. El detalle de una fila no va ahí: tiene su ficha o se abre en su sitio (`DESIGN.md` › Dónde se explica una fila).
- Issues, Proyectos y Catálogo son listas a todo el ancho.
- No hay cajas de aviso: lo pendiente se marca donde está (el día en el mes, la fila, el contador del menú).

## El trazo de la issue

El elemento que une el producto. Las mismas columnas en todas las filas y dos líneas como mucho: **qué es | de quién | trazo | cuánto**.

```
Issue                              Quién           7 dic  14 dic  hoy   Sesiones     Coste  Normal
En curso                                                                           53,12 €
Migrar autenticación a OIDC   ✎    Ana Usuaria   ───▮▮─█▮─█▮──▮▮●            2/7   31,40 €    3,2×
portal-proveedores #142, Feature                      ░░░░░░
```

- **Qué es**: el título abre la ficha y toda la fila lo pulsa; debajo, repo, número y tipo. Si hay algo que contar, un icono: la nota se lee ahí al pasar y, entera, en la ficha (D208).
- **De quién**, solo si se mira el equipo.
- **Trazo**, sobre un calendario común a todas las filas: cada **sesión** es una barra más alta cuanto más costó, en tinta si la issue está entregada, rayada si sigue en curso y en rojo si llenó el contexto (3 o más llamadas por encima del 70 %, D106). El punto es el merge. La **banda gris** es lo que dura una issue normal de su tipo.
- **Cuánto**: las sesiones (en rojo, las que llenaron el contexto), el coste y cuántas veces lo normal («3,2×»; en rojo, más del doble).
- La leyenda solo nombra lo que sale en ese dibujo y no se explica solo; el resto está en «Cómo se lee».
- PR lista, revisiones y CI en rojo solo se dibujan en la ficha, donde el trazo es grande y hay sitio para nombrarlos. En Equipo, el eje es relativo («día 1, día 6…»).
- En móvil quedan el título y sus datos, el coste y las veces; el calendario está en la ficha.

## Navegación (D95, D207, D209)

- **Buscar** (`Ctrl K`), lo primero del menú: pantallas y, al escribir, issues, proyectos y, para un manager, la semana de cualquiera con uso de IA en los últimos tres meses.
- Barra lateral de shadcn, plegable a iconos (`Ctrl B`), que recuerda cómo se dejó. Horas va con Tu trabajo, Issues y Equipo: es de todos los días. Detrás, Gestión; al pie, Ajustes y la persona, cuyo menú lleva «Tema» (un submenú que no se cierra al elegir) y «Salir».
- Sin rol de manager, Gestión solo tiene Proyectos (D95).
- **Contadores en rojo**, sin fondo, a la derecha (en tinta, en la pantalla en la que estás): días sin confirmar o con un envío rechazado (D167), cosas por decidir, lo que falla en Salud (D105), lo que falta en Ajustes. Un lector de pantalla oye qué cuentan. Son el aviso de lo pendiente: no hay banners.
- La pantalla en la que estás va con el fondo del subrayador. La ficha marca Issues y el informe de cliente, Cierre de mes.
- El informe de cliente no está en el menú: es lo que sale de cerrar un mes.
- **Arriba, una barra** con el nombre de la pantalla y el periodo, si lo hay (en Cierre de mes y Salud, la fecha de hoy; en Tu trabajo e Issues, la semana o el mes van bajo el título): dice dónde se está, no lo que se puede hacer. En móvil abre el menú en un panel.

## Tu trabajo (`/`, todos)

La semana de la persona contada por sus issues (D36).

- El título dice la semana: «Entregaste 3 issues por 68,30 €». Debajo, qué semana es: los porqués están en cada fila.
- **Issues**: «Entregadas» y «En curso», cada grupo con su total, y cada issue con su trazo y sus cifras.
- Al lado, **Horas**, solo si queda algo: cuántas sin confirmar, si el cierre se acerca y «Confirmar el jueves 17». Y **Tu gasto en diciembre** (D82): el total, la previsión, un día por columna y lo de cada suscripción.
- Un manager ve la semana de cualquier persona desde Equipo o desde «Buscar» (D92, D191), sin lo pendiente de Horas.

## Issues (`/work-items`, todos)

- «21 issues, 6 en curso y 15 entregadas». Filtros: Mías / Todo el equipo, tipo y proyecto. Orden: recientes (las que están en curso, por su último uso; las entregadas, por su fecha de entrega), coste, veces lo normal o sesiones.
- La misma lista que Tu trabajo, a todo el ancho. En «Todo el equipo», una columna dice de quién es: el nombre para managers y «Tú» u «Otra persona» para el resto (D92).

## Ficha de la issue (`/work-items/:id`, todos)

- En la barra, «Issues › osiris-platform #1150»; bajo el título, «Feature, entregada el viernes 18» y, a su lado, «Ver en GitHub».
- **Día a día**: el trazo grande, un día por columna, con los hitos nombrados debajo y la nota con su consejo. Pulsar una sesión la marca también en la tabla.
- **Sesiones**: el día, una vez por día; persona (solo managers), herramienta, llamadas, contexto y coste.
- Al lado, **Frente a una Feature normal**: una tabla con cada medida y lo normal de su tipo, en rojo lo que se sale de lo normal (más del doble; en el contexto, también si alguna sesión tuvo contexto alto; en la caché, menos de la mitad; en las horas, más del doble de lo estimado). Una lista corta se compara mejor que cuatro cifras grandes y ocho barras. **Modelos**: el reparto y, en una línea, el esfuerzo. **Datos**: cliente, proyecto, tarea y el tamaño de la PR.
- Sin referencia (menos de 10 entregadas de su tipo) o sin tipo, la tabla sale sin lo normal y lo dice.
- Una issue sin usos, también una anterior al lanzamiento a la que aún enlazan Proyectos o el comentario de su PR, no tiene ficha: lo dice y lleva a Issues (D214).

## Equipo (`/team`, todos; D91, D93)

Pensada para la retro mensual.

- El título es el hallazgo de más efecto (`11-insights.md` § 5.2) y la entradilla, su segunda medida. Filtros: periodo, cliente, herramienta y, solo managers, persona.
- **Dos Feature típicas, día a día**: una por grupo del hallazgo. Sin hallazgo, la issue normal de cada tipo.
- **Por tipo de issue**: una sola tabla para coste y ciclo, qué salió y cómo se trabajó, con **los tipos en columnas**: lo que se compara queda uno al lado del otro. Cada medida se define al pasar por su nombre. Los tipos con menos de 10 entregadas no ocupan columna: una línea dice cuántas llevan.
- Al lado, los dos hallazgos siguientes y **Modelo y esfuerzo**. Después, **Por herramienta** y, solo managers, **Feature por persona** (D92): quien no llega a 10 sale con los huecos que le faltan, sin cifras. Están todas las personas con uso en el periodo, también si nadie ha entregado nada: desde aquí se abre la semana de cada una.
- Sin referencia en ningún tipo, «Cuánto falta para comparar»: los huecos de cada tipo.

## Horas (`/timesheet`, todos)

La revisión diaria (D62): el único sitio donde se confirma.

- El título es el día; debajo, su estado. Se cambia de día con las flechas (saltan el fin de semana), «Hoy» o el mes, que está al lado y enseña de un vistazo qué falta. No hay pestañas de semana: el mes ya lo dice.
- **La hoja del día**: una línea por tarea de Redmine (qué, de dónde sale, − horas + y su coste). Debajo, **«Sin tarea»** en rojo, agrupado por repositorio y rama o por carpeta (D85): se marca qué y se asigna desde la barra flotante (D209). No hay un selector por grupo.
- Al pie, la jornada en una barra (lo del día, lo que ya está en Redmine y la marca de la jornada) con su frase, y «Confirmar y enviar a Redmine», que no cambia de nombre: con algo sin tarea está desactivado y el motivo es la cabecera en rojo.
- **Confirmar** (`Ctrl ↵`): las cifras pasan de lápiz a tinta de fila en fila y el día se rellena en el mes. Teclado: `j`/`k`, `+`/`−`, `Ctrl ↵`; están en la ayuda de la hoja.
- Ningún aviso de la jornada es rojo: que falten horas no es un error. La jornada sale del calendario laboral (D84, D108).

## Proyectos (`/projects`, todos; Gestión)

- «Optimización de hornos usa 2,3 veces la IA por hora de la media»; la entradilla da el total del área. Filtros: periodo y Coste / Tarifa API.
- **Por cliente**, de más a menos IA por hora: cada cliente con su total; cada proyecto con su gasto por días (por semanas, con «3 meses»; sin esa columna si el periodo incluye un mes cerrado anterior al lanzamiento, D214), su total, horas, la IA por hora como cifra principal y cuánto se separa de la media. En rojo, más de un 30 % por encima. Al pie, el área y lo que está sin imputar (D199).
- **La ficha de un proyecto** (D209): el gasto día a día (semana a semana, con «3 meses»; sin esa hoja en el mismo caso que en la lista), por tarea de Redmine e issues con más gasto; al lado, su IA por hora frente al área y, solo managers, por persona (D10). El titular es su nombre y, debajo, lo que ha cambiado (`11-insights.md` § 6). Junto a él, su último informe (solo managers, D198). Conserva el periodo y la cifra elegidos.

## Cierre de mes (`/period-close`, manager; Gestión)

El momento en que **todo el mes pasa de lápiz a tinta**.

- El título dice qué falta: «Noviembre se puede cerrar en cuanto decidas un modelo». Al lado, **Cerrar noviembre**, desactivado con su motivo mientras haya bloqueos.
- **Modelos sin decidir**: la misma lista que en Catálogo.
- **Días por persona**: una fila por persona con sus laborables (tinta confirmado, rayado sin confirmar, gris sin uso) y «19 de 19». En una línea a todo el ancho, solo si hay algo: qué días faltan, qué dispositivo está sin conexión o de qué herramienta no llega telemetría o faltan llamadas (D104, D105). El manager no confirma por nadie. Un mes cerrado anterior al lanzamiento no lleva esta hoja (D214).
- **Los días sin confirmar no bloquean** (D50), y no hay casilla de «acepto»: «Cerrar» primero enseña cómo quedará el mes, con las filas afectadas marcadas y sus días en cuadro hueco. Entonces, «Cerrar así» o «Esperar». La consecuencia se ve en los datos, no en un texto legal.
- Al lado, lo que cuesta el mes por suscripción (con ajustes, D55, y usos sin precio, D103) y los meses cerrados con sus informes; los de clientes archivados, al final y con «(archivado)» (D86). Un ajuste que suma 0 € no sale (D194). **Reabrir** pide un motivo y solo vale para el último; no se ofrece en un mes anterior al lanzamiento (D214).

## Informe de cliente (`/reports`, manager)

- «Informe de octubre»; el cliente ya está en el filtro y en grande en el documento. Acciones: «Guardar PDF» (la impresión del navegador, D69) y «Excel». Filtros: cliente (los archivados con uso o ajustes en el mes, al final), mes y detalle (Proyectos, Tareas, o PR y modelos; D49).
- **Es el documento tal como se imprime**, en A4 y siempre en claro. El emisor y la fecha, el cliente, una frase con el total, una tabla por proyecto y, según el detalle, sus tareas, PR y modelos; al pie, «Cómo leer este informe» (D103). Sin nombres de personas (D10, D59).
- Mes abierto = borrador: el documento con letra de lápiz, «Borrador: las cifras pueden cambiar hasta el cierre» al imprimir y «Imprimir borrador».

## Catálogo (`/catalog`, manager; Gestión)

- «Cinco cosas por decidir». «Sincronizar» a la derecha.
- Cuatro pestañas: **Por decidir** (con su número; se abre en ella si hay algo), **Clientes** (D86), **Proyectos** y **Suscripciones** (D81).
- **Por decidir**: dos listas que se marcan y se responden desde la barra flotante (D209). En modelos, la sugerencia sale en la fila («Parece GPT-5.3 Codex») y la primera al asignar; nada se aplica solo. En proyectos, se elige un cliente, se da de alta uno en su diálogo o se descartan. Lo respondido se queda en su sitio con su respuesta.
- En Clientes y Proyectos, lo que se puede hacer con cada fila va en su «⋯», y lo que pide un dato o confirmar, en un diálogo. «Cambiar de cliente» avisa cuando hay algún mes cerrado desde el lanzamiento: «Si este proyecto tiene gasto en meses cerrados, pasará al cliente nuevo como ajuste en el próximo cierre. Las horas de esos meses no se mueven.» (D194). Los demás proyectos de Redmine son la otra vista de Proyectos (D148).

## Salud (`/health`, manager; Gestión; D105)

¿Estamos perdiendo datos? El título es lo más urgente y la entradilla, su plazo o qué pasa con los datos. Una hoja por problema (herramientas, dispositivos, issues con una tarea que no vale), solo si lo hay, y después las relecturas; cada fila, qué es, de quién y su estado, y se abre en su sitio con qué pasa con los datos, el comando que lo arregla y a quién afecta. Son dos frases: no piden otra pantalla ni un panel. Al lado, el servidor. «Pedir relectura» es un diálogo (D170). Un dispositivo conectado sin uso no es un problema. Los usos que rechaza el servidor salen con su motivo, sin sumar al contador (D218).

## Ajustes (`/settings`, todos)

- Tres pestañas, **Cuenta**, **Dispositivos** y **Privacidad**, con un número en la que tenga algo pendiente; se abre en ella. El título es de la pestaña: en la del problema, el problema; en Privacidad, «Forge nunca lee tus prompts ni tu código».
- **Cuenta**: la clave de Redmine, tu ficha y el calendario laboral del año (D84, D108), solo lectura. Quitar la clave se confirma en un diálogo: «Las horas que confirmes esperarán a que pongas otra.»
- **Dispositivos**: son pocos, así que cada uno se ve entero, en su hoja. Cada herramienta con su versión y su estado: «Último uso hace 2 h», «Sin usos todavía» o, en rojo (en grafito si va a otro sitio), «No llega telemetría desde el 14» o «Faltan llamadas desde el 14», con qué hacer (D104). Codex de terminal, a 0 € y con dónde ver su tarifa API (D213). Si otro dispositivo de la persona sí se conecta, se dice como un hecho (D172); si además le falla una herramienta, manda la herramienta. Quitar uno se confirma en un diálogo que dice que lo pendiente se envía si se vuelve a entrar en él con `forge login`.
- **Instalar Forge**: la misma guía que en Primeros pasos (`InstallGuide`), en «Añadir dispositivo» y, sin ninguno, en la propia pestaña.
- **Privacidad** (D59, D79): qué recoge y qué no, quién ve qué y un uso tal cual sale del dispositivo, con para qué sirve cada campo.

## Primeros pasos (`/onboarding`)

- **Ruta y marco propios** (D221): es un recorrido que se hace una vez, así que no lleva el menú, la barra ni el buscador (`DESIGN.md` § Primeros pasos). Se abre en el primer acceso de una persona sin dispositivos; «Terminar más tarde» lleva a Tu trabajo, que recuerda cuántos pasos faltan. En el último paso no sale.
- **Antes de empezar** (qué recoge y qué no: la confianza, antes de instalar), **Instala Forge** (se completa sola con el primer heartbeat) y **Conecta Redmine** (hecho si la clave se dio en `forge setup`; se puede dejar). Al acabar, «Ir a Tu trabajo».
- La SPA **refleja** lo que hace el CLI; no lo repite.

## Estados vacíos y avisos

- Dentro de la hoja que estaría llena: qué pasa y el siguiente paso, con el control **en el mismo sitio** (la clave de Redmine se pega en Horas, no en Ajustes). El porqué, solo si no se sobreentiende.
- Lo que ya se ve se conserva aunque falle una lectura. Si no hay nada que enseñar, la hoja dice qué no se pudo leer y ofrece «Reintentar»: nunca un vacío ni un «no hay» (D220). El titular se queda con el nombre de la pantalla («Proyecto» o «Issue» en una ficha) y los contadores que salen de esa lectura no se enseñan. Si solo falla una parte, lo demás se ve y la parte que falta lo dice en su sitio.
- Errores sin disculpas ni vaguedad: qué falla y qué pasa con los datos («El servidor no responde. Tus dispositivos guardan el uso y lo enviarán cuando vuelva.»).

## Statusline y comentario de la PR

- **Statusline**: el segmento de Forge al final de la del usuario: `◆ #4821 hoy 11,30 €`, `◇ sin tarea`, `◇ ayer sin confirmar` y, desde el 70 % de contexto, `▲ contexto 78 %` (D33, D91). Con una herramienta del equipo sin telemetría, `◇ Forge no recibe opencode`, y si faltan llamadas, `◇ faltan llamadas de opencode` (D104); con una recién activada, `◇ reinicia Claude Code para que Forge la cuente` (D211). Con el envío parado, `◇ Forge: sesión caducada, forge login`, `◇ Forge: dispositivo revocado, forge login` o `◇ Forge: tu cuenta no tiene acceso` (D216). Es texto plano, sin color; el toast de opencode dice lo mismo, salvo el contexto.
- **Comentario de la PR**: el total, el desglose por herramienta, la tarea Redmine y, con referencia, cuántas veces lo normal de su tipo, con «Ver en Forge», que abre la ficha. Sin nombres (D37, D59).

## Reglas de detalle

- El rayado es para lo que está en curso o sin confirmar; en un mes abierto, los totales van en tinta, salvo en el borrador del informe: nadie tiene que hacer nada con ellos.
- Barras que se comparan entre sí comparten escala.
- Si no hay sugerencia, no se ofrece aceptarla.
- Un estado confirmado cambia también el texto, no solo el color.
- Un nombre largo se corta con puntos suspensivos y se lee entero al pasar y en su detalle.
- Voz activa y el mismo verbo en el botón y en lo que pasa después.
- **Menos texto**: cada frase se gana su sitio. Antes de añadir una, se busca cuál sobra.

## Lo que evitamos a propósito

- La plantilla genérica de panel: tarjetas blancas idénticas con una cifra grande, azul corporativo y una fuente cualquiera (D207).
- Tarjetas dentro de tarjetas (D208).
- El panel de detalle al lado de una lista para todo (D209): estrecha la lista y deja el detalle en una tira. Lo que tiene sustancia merece su ficha.
- Títulos y anchos que cambian según lo que toque decir (D209).
- Un selector por fila: N veces la misma pregunta (D208).
- El cuaderno como disfraz: cuadrícula de fondo, margen rojo doble, puntos guía. Son ruido: la metáfora se queda en lo que codifica algo.
- Crema + serif + terracota, y negro con un acento ácido.
- Explicar con un párrafo lo que se puede definir en el sitio (`Term`, `Hint`).

## Prototipo

`docs/design/prototype/` es el punto de partida de P2.1a, con un visor local (ver su `README.md`). Sirve para ver qué estados tiene cada pantalla; las medidas, la anatomía y los textos los mandan `DESIGN.md`, este documento y `11-insights.md` (D207).
