# ⚡ Watt are you browsing?

**Un chargeur USB qui devine quel site tu regardes sur ton téléphone, rien qu'en mesurant le courant qu'il consomme.**

Pas de câble de données, pas d'appli, pas d'accès au réseau : juste un capteur de courant à 3 € glissé entre le chargeur et le téléphone. Chaque site web a sa « signature électrique » : les rafales de téléchargement allument la radio, le JavaScript fait chauffer le processeur, et sur un écran OLED une page blanche consomme beaucoup plus qu'une page sombre. Un modèle de machine learning apprend ces signatures et reconnaît le site en 12 secondes.

![démo](docs/demo.gif)

> 🧪 **Statut : version virtuelle.** Tout tourne aujourd'hui sur un **simulateur** physique des traces de courant (le matériel arrive plus tard). Les chiffres ci-dessous viennent de ce simulateur, pas de mesures réelles : ils montrent que la chaîne complète fonctionne et quelles variables comptent. Le firmware Arduino et les commandes de capture réelle sont déjà prêts (voir [Passer au vrai matériel](#-passer-au-vrai-matériel)).

---

## Pourquoi c'est intéressant

On se méfie du « juice jacking » (un chargeur public qui vole des données via les broches USB). La parade classique, c'est le câble *charge-only* ou le « USB condom » qui coupe les fils de données. **Cette attaque passe à travers les deux** : elle n'utilise que l'alimentation, qui doit forcément passer.

L'idée vient de la recherche académique (voir [Travaux d'origine](#-travaux-dorigine)), mais à ma connaissance il n'existait **aucun outil open source** pour la reproduire soi-même. Ce dépôt en est un : simulateur, classifieur, firmware, expériences sur les contre-mesures.

## Résultats (simulés)

20 sites populaires, 60 visites chacun, validation croisée 5 plis, capteur à 500 Hz, batterie pleine, WiFi :

| | Précision |
|---|---|
| Hasard | 5 % |
| **Top-1** (le bon site en 1re position) | **80 %** |
| **Top-3** (le bon site dans les 3 premiers) | **96 %** |

![traces](docs/traces.png)

![matrice de confusion](docs/confusion.png)

Ce que les expériences montrent :

- **Pas besoin d'un capteur rapide.** À 10 mesures par seconde on reste à 76 % : l'essentiel de l'info est dans la forme lente du chargement (quand la radio s'allume, quand l'écran change de couleur). Un INA219 bas de gamme suffit.
- **Une batterie pleine fuit le plus.** Quand le téléphone charge fort (batterie à 50-80 %), le circuit de charge régule le courant d'entrée et écrase le signal (45 %). Batterie presque pleine, il ne reste que la conso du téléphone : 80 %. Ironiquement, c'est le cas typique du téléphone qu'on laisse brancher sur la table de nuit… ou à une borne d'aéroport.

![fréquence](docs/sampling_rate.png)
![batterie](docs/battery.png)

## 🛡️ Contre-mesures

![défenses](docs/defenses.png)

| Défense | Effet (simulé) | Commentaire |
|---|---|---|
| Câble charge-only / « USB condom » | ❌ aucun | Les fils d'alimentation restent, c'est tout ce dont l'attaque a besoin. |
| 4G au lieu du WiFi | ❌ aucun | La « queue » radio de la 4G change la forme mais pas la fuite. |
| Bruit aléatoire (le téléphone gaspille de l'énergie au hasard) | ⚠️ 80 % → 65 % | Le modèle moyenne le bruit. Il faudrait beaucoup d'énergie pour vraiment masquer. |
| **Tampon batterie à tirage constant** | ✅ 80 % → 13 % | Le téléphone se charge à courant fixe, la conso réelle est prise sur la batterie. Seule la consommation *moyenne* fuit encore un peu. |
| Charger depuis une **batterie externe à soi** | ✅ | Même principe en pratique : la borne publique ne voit que la batterie externe qui se recharge. |

**En clair :** sur une borne publique, branche ta propre batterie externe, pas ton téléphone.

---

## 🚀 Lancer la démo (sans matériel)

```bash
git clone https://github.com/ilyes-benkhadra/watt-are-you-browsing
cd watt-are-you-browsing
pip install -r requirements.txt

python -m wattspy simulate --per-site 60          # 1200 visites simulées -> data/sim.npz
python -m wattspy train data/sim.npz --confusion docs/confusion.png
python -m wattspy guess --site youtube            # simule une nouvelle visite et devine
python -m wattspy guess --site youtube --defense buffer   # même chose avec la contre-mesure
python -m wattspy experiments                     # régénère toutes les figures + docs/results.json
```

> 🪟 **Sous Windows**, si `pip` ou `python` ne sont pas reconnus, utilise le lanceur `py` : `py -m pip install -r requirements.txt`, puis `py -m wattspy ...`. Si `py` n'existe pas non plus, installe Python depuis [python.org](https://www.python.org/downloads/) en cochant « Add python.exe to PATH ».

Options utiles pour `simulate` et `guess` : `--fs` (fréquence du capteur), `--battery 0.5`, `--network lte`, `--defense noise|buffer`.

## 🔬 Comment marche le simulateur

`wattspy/sim.py` modélise le courant USB comme la somme de ce que consomme le téléphone, filtrée par le circuit de charge :

```
I_usb(t) = chargeur( écran(luminosité(t)) + CPU(rendu, JS) + radio(téléchargements, queue) + repos , batterie )
```

- **Profil de site** : poids de la page, nombre de « vagues » de ressources, part de JavaScript, page claire/sombre, vidéo en autoplay, pubs, fil infini. Ces traits sont des **estimations à la main**, pas des mesures : ils rendent les sites différents de façon plausible.
- **Aléas de chaque visite** : débit réseau, latence, cache, contenu qui change (pubs, image du jour), luminosité auto, appli en arrière-plan, instant exact du clic, bruit et quantification du capteur INA219.
- **Chargeur** : batterie pleine = le courant du téléphone passe tel quel ; en charge = le contrôleur plafonne et lisse le courant d'entrée.

Les features (`wattspy/features.py`) : enveloppe à 10 Hz, dérivée, énergie cumulée, spectre FFT en 40 bandes et statistiques. Le classifieur est un Extra-Trees (scikit-learn).

## 🔌 Passer au vrai matériel

### Liste d'achat (~12-15 €)

| Pièce | Prix indicatif |
|---|---|
| Arduino Nano (clone) ou Uno | ~5 € |
| Module **INA219** (shunt 0,1 Ω, I²C) | ~3 € |
| Breakout USB-A **femelle** (côté téléphone) + breakout USB-A **mâle** ou câble USB à dénuder (côté chargeur) | ~3 € |
| Breadboard + fils Dupont | ~3 € |
| *Option* : INA226 (meilleure résolution) ou ESP32 (version autonome WiFi) | ~4-6 € |

### Câblage

```
 Chargeur 5V ──VBUS──► INA219 VIN+   INA219 VIN- ──VBUS──► Téléphone
 Chargeur   ──GND─────────────────────────────────GND──► Téléphone
 Chargeur   ──D+/D-───────────────────────────────D+/D-─► Téléphone   (laisse passer, pour la charge rapide)

 INA219 VCC → Arduino 5V   GND → GND   SDA → A4   SCL → A5
 Arduino ── USB ──► ordinateur (enregistrement)
```

⚠️ Reste sous ~1,5 A (limite du shunt 0,1 Ω avec ce réglage) : désactive la charge rapide ou utilise un chargeur 5 V / 1 A.

### Capturer et entraîner sur de vraies traces

1. Téléverse `firmware/wattspy_ina219/wattspy_ina219.ino` (Arduino IDE, 500000 bauds).
2. Pour chaque site, enregistre ~30 visites sur **ton** téléphone :
   ```bash
   python -m wattspy capture --port /dev/ttyUSB0 --label wikipedia --n 30
   ```
   (Entrée → ouvre le site sur le téléphone → 12 s d'enregistrement.)
3. Entraîne sur les vraies données, puis devine en direct :
   ```bash
   python -m wattspy train "data/real/*.npz" --confusion docs/confusion_real.png
   python -m wattspy live --port /dev/ttyUSB0
   ```

Idées pour la suite : comparer simulé vs réel, version ESP32 cachée dans un boîtier de chargeur, réseau de neurones 1D, mode « monde ouvert » (détecter un site inconnu), deviner l'appli ouverte plutôt que le site.

## 📚 Travaux d'origine

Ce projet est une implémentation DIY et open source d'idées publiées par :

- Q. Yang, P. Gasti, G. Zhou, A. Farajidavar, K. Balagani, analyse de puissance USB pour deviner l'activité de navigation sur smartphone, *IEEE Transactions on Information Forensics and Security*, 2017. [PDF](https://www.cs.wm.edu/~qyang/paper/USB_TIFS_2017.pdf)
- Les mêmes auteurs, extension au navigateur Tor, *Computer Networks*, 2018. [PDF](https://www.cs.wm.edu/~qyang/paper/usb_tor_elsevier_2018.pdf)
- P. Cronin et al., *Charger-Surfing*, USENIX Security 2021 : la même ligne d'alimentation laisse fuir les touches tapées à l'écran.

Le code, le simulateur et les expériences de ce dépôt sont originaux.

## ⚖️ Usage éthique

Projet pédagogique de sécurité. **Uniquement sur tes propres appareils.** Mesurer la consommation du téléphone de quelqu'un d'autre à son insu pour espionner sa navigation est illégal. Le but est de comprendre la fuite et de montrer les contre-mesures.

## Licence

MIT

## 🦇 Autre projet dans ce dépôt

[**EchoCookie**](echocookie/) : une page web qui reconnaît ta pièce à son écho ultrason (super-cookie acoustique) et repère qui bouge dedans en croisant sonar et Bluetooth.
