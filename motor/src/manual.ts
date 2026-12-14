// Manual por secciones: en vez de mandarle al modelo el manual entero en cada respuesta (el de Gozza, unos 85.000 tokens),
// el prompt lleva solo el índice y el agente lee con la herramienta leer_manual las secciones que necesita.
// Un manual chico, o sin títulos para partirlo, se sigue mandando entero.
import type { Herramienta } from "./tipos.js";

export interface Seccion {
  /** Número en el índice, desde 1. */
  n: number;
  titulo: string;
  /** "Para: cadete, cocina…" si la sección lo trae: va al índice para elegir según el rol. */
  para?: string;
  texto: string;
}

/** Debajo de esto (unos 6.000 tokens) partir no ahorra nada: va entero. */
const MINIMO_PARA_PARTIR = 20_000;
/** Con menos secciones que esto, el índice no sirve para elegir: va entero. */
const MINIMO_SECCIONES = 8;
/** Una sección más larga que esto se corta en partes, para no traer de más. */
const MAXIMO_SECCION = 8_000;
/** Lo máximo que devuelve una lectura (unos 5.000 tokens). */
const MAXIMO_LECTURA = 18_000;
/** Cuántas secciones devuelve una búsqueda por palabras, como mucho. */
const MAXIMO_BUSQUEDA = 6;

const ultimo = new Map<string, { texto: string; secciones: Seccion[] | null }>();

/** Parte el manual en secciones por sus títulos (#, ## o ###). Devuelve null si conviene mandarlo entero. */
export function partirManual(texto: string, clave = ""): Seccion[] | null {
  const guardado = ultimo.get(clave);
  if (guardado?.texto === texto) return guardado.secciones;
  const secciones = partir(texto);
  if (ultimo.size > 20) ultimo.clear();
  ultimo.set(clave, { texto, secciones });
  return secciones;
}

function partir(texto: string): Seccion[] | null {
  if (texto.length < MINIMO_PARA_PARTIR) return null;
  const crudas: { titulo: string; lineas: string[] }[] = [];
  let grupo = "";
  for (const linea of texto.split("\n")) {
    const t = linea.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (t && t[1].length === 1) {
      // Un "# Título" agrupa: se suma al nombre de las secciones que siguen, no es una sección.
      grupo = t[2];
      continue;
    }
    if (t) {
      crudas.push({ titulo: t[2], lineas: [] });
      continue;
    }
    if (!crudas.length) crudas.push({ titulo: grupo || "Introducción", lineas: [] });
    crudas[crudas.length - 1].lineas.push(linea);
  }
  const secciones: Seccion[] = [];
  for (const c of crudas) {
    let cuerpo = c.lineas.join("\n").trim();
    if (!cuerpo) continue;
    let para: string | undefined;
    const p = cuerpo.match(/^Para:\s*(.+)$/m);
    if (p && cuerpo.startsWith(p[0])) {
      para = p[1].trim();
      cuerpo = cuerpo.slice(p[0].length).trim();
    }
    const partes = cortar(cuerpo);
    partes.forEach((parte, i) =>
      secciones.push({
        n: secciones.length + 1,
        titulo: partes.length > 1 ? `${c.titulo} (parte ${i + 1} de ${partes.length})` : c.titulo,
        para,
        texto: parte,
      }),
    );
  }
  return secciones.length >= MINIMO_SECCIONES ? secciones : null;
}

/** Corta un texto largo en partes de hasta MAXIMO_SECCION, por párrafos. */
function cortar(texto: string): string[] {
  if (texto.length <= MAXIMO_SECCION) return [texto];
  const partes: string[] = [];
  let actual = "";
  for (const parrafo of texto.split(/\n(?=\S)/)) {
    if (actual && actual.length + parrafo.length > MAXIMO_SECCION) {
      partes.push(actual.trim());
      actual = "";
    }
    actual += parrafo + "\n";
  }
  if (actual.trim()) partes.push(actual.trim());
  return partes;
}

/** Lo que va en {{conocimiento}}: cómo usar el manual y su índice. */
export function indiceDelManual(secciones: Seccion[]): string {
  const lineas = secciones.map((s) => `${s.n}. ${s.titulo}${s.para ? ` — ${s.para}` : ""}`);
  return [
    "Acá tenés solo el índice del manual: el texto de cada sección no está en este mensaje.",
    "- Para cualquier duda sobre el sistema, antes de responder leé con `leer_manual` las secciones que hagan falta: pasá sus números y, si dudás de cuál es, también palabras para buscar. Pedí varias de una vez.",
    "- Respondé solo con lo que leíste en las secciones, nunca con lo que suponés por el título.",
    "- Si lo que leíste no lo responde, buscá de nuevo con otras palabras (la persona dice \"feriado\" y el manual \"días especiales\") antes de decir que el sistema no lo tiene.",
    "",
    ...lineas,
  ].join("\n");
}

function normalizar(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

const VACIAS = new Set(
  "como cuando donde para que por con los las del una uno unos unas este esta esto ese esa eso hay hace hago puedo puede tengo tiene sin mas pero sus mis tus ver algo cual cuales quien".split(" "),
);

/** Raíces de las palabras de una búsqueda: sin tildes ni palabras vacías, cortadas a 5 letras (pedido, pedidos) o a 4 si es corta (pauso, pausar). */
function raices(busqueda: string): string[] {
  const palabras = normalizar(busqueda).match(/[a-z0-9ñ]{3,}/g) ?? [];
  return [...new Set(palabras.filter((p) => !VACIAS.has(p)).map((p) => p.slice(0, p.length <= 5 ? 4 : 5)))];
}

/** Las secciones que más palabras de la búsqueda tienen (el título vale más que el cuerpo). */
export function buscarEnManual(secciones: Seccion[], busqueda: string, cuantas = MAXIMO_BUSQUEDA): Seccion[] {
  const r = raices(busqueda);
  if (!r.length) return [];
  return secciones
    .map((s) => {
      const titulo = normalizar(s.titulo);
      const cuerpo = normalizar(s.texto);
      let puntos = 0;
      for (const raiz of r) puntos += titulo.includes(raiz) ? 3 : cuerpo.includes(raiz) ? 1 : 0;
      return { s, puntos };
    })
    .filter((x) => x.puntos > 0)
    .sort((a, b) => b.puntos - a.puntos || a.s.n - b.s.n)
    .slice(0, cuantas)
    .map((x) => x.s);
}

/** Arma el texto que devuelve leer_manual: las secciones pedidas primero, después las encontradas, sin pasarse del máximo. */
export function leerSecciones(secciones: Seccion[], numeros: number[], busqueda: string): string {
  const elegidas: Seccion[] = [];
  const sumar = (s: Seccion | undefined) => {
    if (s && !elegidas.includes(s)) elegidas.push(s);
  };
  for (const n of numeros) sumar(secciones[Math.trunc(n) - 1]);
  if (busqueda.trim()) for (const s of buscarEnManual(secciones, busqueda)) sumar(s);
  if (!elegidas.length) {
    return "No encontré nada con eso. Probá con otros números del índice o con otras palabras (las que usaría el sistema, no las de la persona).";
  }
  const textos: string[] = [];
  const quedaron: number[] = [];
  let largo = 0;
  for (const s of elegidas) {
    const bloque = `## [${s.n}] ${s.titulo}${s.para ? `\nPara: ${s.para}` : ""}\n${s.texto}`;
    if (textos.length && largo + bloque.length > MAXIMO_LECTURA) {
      quedaron.push(s.n);
      continue;
    }
    textos.push(bloque);
    largo += bloque.length;
  }
  if (quedaron.length) textos.push(`(No entraron, pedilas aparte si hacen falta: ${quedaron.join(", ")}.)`);
  return textos.join("\n\n");
}

/** La herramienta leer_manual para un manual ya partido. La agrega el motor solo; no se elige en la ficha. */
export function herramientaManual(secciones: Seccion[]): Herramienta {
  return {
    definicion: {
      name: "leer_manual",
      description:
        "Lee secciones del manual del sistema. Pasá los números del índice que necesitás y, si no estás seguro de cuál es, palabras para buscar en todo el manual (también en los consejos). Podés pasar las dos cosas juntas.",
      input_schema: {
        type: "object",
        properties: {
          secciones: { type: "array", items: { type: "integer" }, description: "Números del índice, por ejemplo [12, 40]." },
          buscar: { type: "string", description: "Palabras para buscar, por ejemplo \"pausar tienda cerrar pedidos\"." },
        },
        additionalProperties: false,
      },
    },
    async ejecutar(entrada) {
      const numeros = Array.isArray(entrada.secciones) ? entrada.secciones.map(Number).filter((n) => Number.isFinite(n)) : [];
      return leerSecciones(secciones, numeros, String(entrada.buscar ?? ""));
    },
  };
}
