# 🦇 EchoCookie — ta pièce est un traceur

Une simple page web joue un **chirp ultrason inaudible (18–20,5 kHz)** dans les haut-parleurs du PC, écoute l'écho au micro, et en tire deux choses :

1. **Une empreinte acoustique de la pièce** qui sert de *cookie* : le site **reconnaît ta chambre** à la prochaine visite, même en navigation privée, avec un VPN ou depuis un autre navigateur, parce que l'empreinte est stockée côté serveur.
2. **Qui bouge dans la pièce**, en croisant le sonar (il voit les corps) avec le Bluetooth (il voit les téléphones) : on repère même **une personne qui n'a aucun appareil sur elle**.

Tout tourne dans le navigateur avec la Web Audio API, **sans aucune dépendance**.

![démo](demo.gif)

## Pourquoi ce n'est pas un énième sonar web

Le sonar dans le navigateur existe déjà et est bien fait ([echoscope](https://github.com/lifeart/echoscope), [ultrasound-motion-webapp](https://github.com/jake-g/ultrasound-motion-webapp), le papier [SonarSnoop](https://arxiv.org/pdf/1808.10250)). Ici l'angle est l'**usage détourné comme traceur** : l'empreinte de pièce comme super-cookie (un risque évoqué sur une [liste W3C en 2016](https://lists.w3.org/Archives/Public/public-media-capture/2016Jun/0051.html) mais sans démo publique), et la **fusion sonar + Bluetooth** pour dé-anonymiser les présences — que des papiers, aucun repo trouvé.

## Essayer

```bash
node server.js          # puis http://localhost:8080
```

`localhost` est un contexte sécurisé : le micro marche. Choisis `Micro réel` pour une vraie pièce, ou laisse `Simulation` : des pièces virtuelles et deux personnes qui bougent sont générées, rien à brancher.

Démo « super-cookie » : enregistre une pièce, puis rouvre `http://localhost:8080` dans une **fenêtre privée** → le serveur te reconnaît quand même.

## Le scénario d'attaque

La victime croit faire un banal **test micro avant une visio**. En réalité la page sonde la pièce en continu. C'est la partie la plus réaliste : il suffit d'un prétexte qui justifie l'accès micro.

## Comment ça marche

| Étape | Fichier |
|---|---|
| Chirp, FFT, filtre adapté, alignement sur le trajet direct, empreinte, détection de mouvement, fusion BLE | [`sonar-core.js`](sonar-core.js) |
| Pièces virtuelles + simulateur de micro (échos murs/meubles + personnes + bruit) | [`sim.js`](sim.js) |
| Page de démo | [`index.html`](index.html) / [`app.js`](app.js) |
| Serveur « traceur » (sert la page + garde les empreintes) | [`server.js`](server.js) |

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
node test.mjs
```

Sur 8 pièces × 15 revisites (volume, latence, PC déplacé de quelques cm) : **120/120 pièces reconnues, 0 faux positif sur 840 comparaisons**, les deux personnes détectées et correctement fusionnées, et **0 fausse cible dans une pièce vide**.

## Limites (honnête)

- Le micro doit être autorisé — d'où le prétexte « test micro ».
- 18–20 kHz : audible par certains jeunes et par beaucoup d'animaux.
- Reconnaissance robuste à quelques cm de déplacement du PC, pas à 30 cm.
- La fusion suppose 1 personne ≈ 1 appareil ; les chiffres ci-dessus viennent du simulateur.

## Éthique

Projet **défensif / éducatif** : montrer qu'un simple accès micro web suffit à pister une pièce et ses occupants. Teste uniquement chez toi ou avec consentement.
