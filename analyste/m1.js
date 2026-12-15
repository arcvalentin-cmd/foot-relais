// M1 de l'analyste : les fonctions fit, pois et predict sont LUES TELLES QUELLES dans foot-relais/worker.js.
// Aucune copie, aucune réécriture : le texte est extrait du fichier du relais, son empreinte est vérifiée,
// puis il est exécuté dans un contexte isolé. Si le relais change ces fonctions, l'analyste refuse de démarrer.
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import vm from "node:vm";

export const FICHIER_RELAIS = new URL("../worker.js", import.meta.url);
// SHA-256 du texte extrait (de « function fit(ms){ » jusqu'à « function freshInfo( » exclu), au commit bc1a13c.
export const EMPREINTE_FONCTIONS = "1583986f67027aec5315a27652ca274bd370431e26d273c391a885dabc436823";

export const sha256 = x => createHash("sha256").update(x).digest("hex");

export function extraireM1(texte){
  const a = texte.indexOf("function fit(ms){"), b = texte.indexOf("function freshInfo(");
  if (a < 0 || b < a) throw new Error("fonctions fit/predict introuvables dans worker.js");
  return texte.slice(a, b);
}

export function chargerM1(texte){
  const src = extraireM1(texte === undefined ? readFileSync(FICHIER_RELAIS, "utf8") : texte);
  const h = sha256(src);
  if (h !== EMPREINTE_FONCTIONS) throw new Error("fit/predict du relais ont changé (empreinte " + h + ") : arrêt");
  const ctx = vm.createContext({});
  vm.runInContext(src + "\nglobalThis.__m1 = {fit, pois, predict};", ctx);
  return ctx.__m1;
}
