# 🛰️ EchoCookie — scanner une pièce au son, sans y entrer

Une page web joue un **chirp ultrason inaudible (18–20,5 kHz)** dans les haut-parleurs du PC, écoute l'écho au micro, mesure le **temps de retour** des ondes → des distances, et en reconstruit la pièce.

> « Sans y entrer » = l'attaquant n'est pas dans la pièce, mais **le capteur, c'est le PC de la victime** : ses haut-parleurs émettent, ses micros écoutent, et l'attaquant regarde le flux **en temps réel, à distance**. Ce n'est pas du radar à travers les murs depuis l'extérieur.

Le produit principal, c'est la **scène live** :

🛰️ **Suivre en temps réel ce qui bouge dans la pièce** — une vue radar (vue de dessus) qui suit les personnes qui se déplacent, comme un sonar de film de SF.

![scène live](live-demo.gif)

Et deux briques autour du même capteur :

- 📐 **Le plan de la pièce** : forme au sol + hauteur sous plafond, à partir du réseau de micros du portable.
- 🦇 **La pièce comme super-cookie** (démo annexe) : le site reconnaît la pièce à son empreinte acoustique (survit au mode privé/VPN), et croise avec le Bluetooth pour repérer une personne sans appareil.

![plan reconstruit](plan-demo.gif)

Tout tourne dans le navigateur avec la Web Audio API, **sans aucune dépendance**.

![démo cookie](demo.gif)

## Pourquoi ce n'est pas un énième sonar web

Le sonar dans le navigateur existe déjà et est bien fait ([echoscope](https://github.com/lifeart/echoscope), [ultrasound-motion-webapp](https://github.com/jake-g/ultrasound-motion-webapp), le papier [SonarSnoop](https://arxiv.org/pdf/1808.10250)). Ici l'angle est l'**usage détourné comme traceur** : l'empreinte de pièce comme super-cookie (un risque évoqué sur une [liste W3C en 2016](https://lists.w3.org/Archives/Public/public-media-capture/2016Jun/0051.html) mais sans démo publique), et la **fusion sonar + Bluetooth** pour dé-anonymiser les présences — que des papiers, aucun repo trouvé.

## Essayer

```bash
node server.js          # puis http://localhost:8080
```

`localhost` est un contexte sécurisé : le micro marche. Choisis `Micro réel` pour une vraie pièce, ou laisse `Simulation` : des pièces virtuelles et deux personnes qui bougent sont générées, rien à brancher.

Démo « super-cookie » : enregistre une pièce, puis rouvre `http://localhost:8080` dans une **fenêtre privée** → le serveur te reconnaît quand même.

Démo « plan de la pièce » : ouvre **`http://localhost:8080/plan.html`**, clique **Scanner**. En simulation, le plan reconstruit (vert) se superpose à la vraie pièce (pointillés) ; tu peux changer les dimensions, la position du PC et le type de réseau de micros.

Démo « scène live » : ouvre **`http://localhost:8080/live.html`**, clique **Démarrer**. Vue radar temps réel ; en simulation, des personnes marchent et sont suivies en direct (blips + traînées).

## Suivre la pièce en temps réel (le cœur du projet)

Même capteur, mais en continu : à chaque ping, on soustrait le fond lent (murs, meubles immobiles) ; **ce qui change, c'est ce qui bouge** — une personne. Son **écho de mouvement** donne la distance, et le décalage entre micros donne l'angle → une **position**, suivie ping après ping avec association de pistes (traînées, identités persistantes).

### Résultats (simulés, boucle fermée)

`node test-live.mjs` — deux personnes marchent sur des trajets connus :

- suivies **100 % du temps** ;
- position : **erreur médiane 5–6 cm** ;
- pièce vide : **0 fausse piste**.

### Ce qui est réaliste sur un vrai portable (honnête)

- **Les gens qui bougent → solide.** C'est le point fort : le mouvement se détache très bien du décor fixe.
- **Leur angle dépend des micros.** 1 micro = distance du mouvement, pas d'angle. 2 micros alignés = angle avec ambiguïté avant/arrière. La page affiche le nombre de canaux réellement fournis par le navigateur.
- **Les meubles fixes = dur en vrai** (échos faibles, nettoyés par l'OS) : nets en simulation, best-effort au micro réel.

## Reconstruire le plan de la pièce

À partir du même setup (haut-parleurs + micros du PC), on reconstruit la **forme de la pièce**, pas seulement les distances :

1. **Distance de chaque surface** : filtre adapté sur le chirp → réponse impulsionnelle → les pics sont les murs, le sol, le plafond (résolution ~7 cm avec 2,5 kHz de bande).
2. **Angle de chaque écho** : les micros du portable sont écartés de quelques cm ; on aligne tous les micros sur une **référence commune** puis on localise le pic de chaque écho au **sous-échantillon** sur chacun → le décalage entre micros (TDOA) donne la direction d'arrivée (DOA). Large bande → pas de repliement spatial, contrairement à la phase d'une porteuse.
3. **Plan au sol** : chaque écho (distance + angle) est un mur → la pièce est l'**intersection des demi-plans** « en deçà de chaque mur » (méthode convexe type [Dokmanić et al. 2013, *Acoustic echoes reveal room shape*](https://www.pnas.org/doi/10.1073/pnas.1221464110)).
4. **Hauteur / 3D** : les échos du sol et du plafond arrivent de la verticale (angle horizontal ≈ 0) ; leurs deux distances s'additionnent = **hauteur sous plafond** → le plan 2D est extrudé en boîte 3D.

### Résultats (simulés, boucle fermée)

`node test-recon.mjs` reconstruit des pièces dont on connaît la vraie géométrie :

- **23/24 pièces** entièrement reconstruites (4 murs, plan fermé) ;
- distance aux murs : **médiane 5 cm** ;
- angle des murs : **médiane 0°**, 90ᵉ pct 3° ;
- surface : **~4 % d'écart** ; hauteur sous plafond : **~9 cm d'écart**.

### Limites physiques (pas de promesse en l'air)

- **Il faut au moins 2 micros, et non alignés pour un plan complet.** Un seul micro ne donne aucune direction (juste les distances, un « radar » 1D). Deux micros alignés — cas fréquent sur un portable — ne lèvent pas l'ambiguïté avant/arrière (on obtient un cône, pas un point) : la page le signale et montre un plan partiel.
- **Le navigateur n'expose pas toujours plusieurs canaux micro.** Beaucoup d'OS pré-mixent en mono. La page affiche le nombre de canaux réellement fournis et dégrade proprement.
- **Deux surfaces à la même distance sont indiscernables** depuis une seule position (un mur pile à la distance du plafond, ou un PC au centre d'une pièce carrée). C'est une limite d'un sonar mono-position, documentée et testée.
- **3D complète : non.** On livre honnêtement un plan 2D au sol + une hauteur (boîte extrudée), pas un maillage 3D détaillé, hors de portée d'un portable.

## Le scénario d'attaque

La victime croit faire un banal **test micro avant une visio**. En réalité la page sonde la pièce en continu. C'est la partie la plus réaliste : il suffit d'un prétexte qui justifie l'accès micro.

## Comment ça marche

| Étape | Fichier |
|---|---|
| Chirp, FFT, filtre adapté, alignement sur le trajet direct, empreinte, détection de mouvement, fusion BLE | [`sonar-core.js`](sonar-core.js) |
| Pièces virtuelles + simulateur de micro (échos murs/meubles + personnes + bruit) | [`sim.js`](sim.js) |
| Reconstruction du plan + objets + suivi temps réel (DOA, demi-plans, hauteur, `MultiMicTracker`) | [`recon.js`](recon.js) |
| Page scène live (radar temps réel) | [`live.html`](live.html) / [`live.js`](live.js) |
| Page plan de la pièce | [`plan.html`](plan.html) / [`plan.js`](plan.js) |
| Page cookie + mouvement (annexe) | [`index.html`](index.html) / [`app.js`](app.js) |
| Serveur (sert les pages + garde les empreintes) | [`server.js`](server.js) |

- **Empreinte** : le profil d'écho moyen (0,25–4 m) est lissé, découpé en 64 cases log et centré-réduit. Comparaison par corrélation de Pearson tolérante à ±2 cases (le PC peut être reposé un peu ailleurs).
- **Mouvement** : un fond complexe lent est soustrait ; tout ce qui change de phase/amplitude est quelqu'un qui bouge. Les pics donnent la distance au PC.
- **Fusion** : on convertit le RSSI Bluetooth en distance et on apparie avec les cibles sonar. Résultat : *porteur d'appareil* / *personne sans appareil* / *appareil posé*.

### Format d'échange Bluetooth

Pensé pour se brancher sur un projet de scan BLE séparé. Importe un JSON :

```json
[ { "id": "aa", "name": "iPhone", "rssi": -62, "txPower": -59 },
  { "id": "bb", "name": "Enceinte", "distance": 3.8 } ]
```

`txPower`, `distance` et `ts` sont optionnels.

## Tests

```bash
node test-live.mjs     # suivi temps réel des personnes
node test-recon.mjs    # reconstruction du plan
node test.mjs          # cookie + mouvement + fusion BLE
```

`test-live.mjs` — deux personnes suivies **100 % du temps**, position **médiane 5–6 cm**, **0 fausse piste** en pièce vide.

`test.mjs` — sur 8 pièces × 15 revisites (volume, latence, PC déplacé de quelques cm) : **120/120 pièces reconnues, 0 faux positif sur 840 comparaisons**, les deux personnes détectées et correctement fusionnées, et **0 fausse cible dans une pièce vide**.

`test-recon.mjs` — reconstruction en boucle fermée : **23/24 pièces** entièrement reconstruites, distance aux murs **médiane 5 cm**, angle **médian 0°**, surface **~4 %**, hauteur **~9 cm** ; plus les cas limites (surfaces confondues, 1 seul micro).

## Limites (honnête)

- Le micro doit être autorisé — d'où le prétexte « test micro ».
- 18–20 kHz : audible par certains jeunes et par beaucoup d'animaux.
- Reconnaissance robuste à quelques cm de déplacement du PC, pas à 30 cm.
- La fusion suppose 1 personne ≈ 1 appareil ; les chiffres ci-dessus viennent du simulateur.

## Éthique

Projet **défensif / éducatif** : montrer qu'un simple accès micro web suffit à pister une pièce et ses occupants. Teste uniquement chez toi ou avec consentement.
