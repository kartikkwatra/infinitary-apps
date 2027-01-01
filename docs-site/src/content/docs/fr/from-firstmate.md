---
title: Migrer depuis kunchenguid/firstmate
description: Importez vos projets, tâches en attente, préférences permanentes et fichiers de secrets depuis un dossier kunchenguid/firstmate vers Infinitary sans modifier ce dossier.
---

Si vous utilisez [kunchenguid/firstmate](https://github.com/kunchenguid/firstmate) dans un terminal pour gérer vos projets, Infinitary peut migrer votre configuration en deux choix.
Votre dossier `kunchenguid/firstmate` n’est jamais modifié, de sorte qu’il continue de fonctionner pendant la migration et après.

## Déroulement d’une migration {#how-a-move-works}

1. Appuyez sur **Migrer mes projets** sous les amorces du premier lancement, appuyez sur **Migrer une configuration kunchenguid/firstmate** dans Réglages → **Projets** (ou lancez la commande du même nom), ou demandez directement à votre second en indiquant le chemin de votre dossier `kunchenguid/firstmate`.
   Sur l’ordinateur de votre second, les boutons et la commande ouvrent le sélecteur de dossier et préparent la demande avec le chemin de ce dossier dans la zone de message sans l’envoyer.
2. Un équipier lit ce dossier ainsi que tout dossier local de seconds assistants sans modifier aucun fichier, puis rapporte les projets trouvés.
3. Votre second propose ces projets sur la carte de configuration de projet d’Infinitary.
   Choisissez ce qu’il faut ajouter et ajustez les réglages de chaque projet avant de confirmer.
4. Une fois les projets ajoutés, l’équipier affiche une seule carte pour le reste : tâches en attente par projet, préférences permanentes reformulées en directives, fichiers de secrets par chemin et travaux encore en cours.
5. Choisissez **Bring these over** pour enregistrer les tâches retenues, sauvegarder les directives retenues et lancer une tâche d’importation de secrets pour chaque fichier retenu.

Si vous n’avez pas indiqué de dossier, votre second vous demande son chemin en une ligne et ne fouille jamais votre disque.

## Ce qui est migré {#what-comes-over}

- **Projets** : chaque projet inscrit disposant d’un clone local devient un projet dans Réglages → **Projets**, avec des suggestions de livraison, de fusion et de rigueur fondées sur son mode dans `kunchenguid/firstmate`.
  Un clone propre doté d’un dépôt distant arrive comme nouveau clone dans votre dossier de projets ; un projet sans dépôt distant ou contenant des modifications locales est lié sur place, avec une note qui l’indique.
- **Tâches en attente** : les éléments en file deviennent des tâches planifiées qui conservent leurs dépendances et leurs notes, et les éléments suspendus en attente de votre décision deviennent des tâches de plan qui vous posent la question sur une carte.
- **Préférences permanentes** : les préférences issues de `data/captain.md` et les périmètres de seconds assistants sont proposées une par une afin que vous choisissiez ce qui devient une directive permanente.
  Une préférence qui laisserait les agents agir sans demander n’est jamais présélectionnée.
- **Fichiers de secrets** : les fichiers `.env` sont proposés par chemin uniquement et ne sont jamais ouverts pendant la migration.
  Chaque fichier coché démarre sa propre tâche via [Secrets](/fr/secrets/), où vous choisissez les clés à conserver sans qu’aucun agent voie une valeur.

## Ce qui reste en place {#what-stays-behind}

- **Travaux en cours** : les tâches actives dans `kunchenguid/firstmate` y restent par défaut afin que deux systèmes ne travaillent jamais en même temps sur la même branche ou pull request.
  Lorsqu’une branche est déjà poussée sans rien de manquant, vous pouvez aussi arrêter cet agent vous-même et laisser Infinitary prendre le relais.
- **Historique et rapports** : les tâches terminées, archives et rapports passés restent dans votre dossier `kunchenguid/firstmate`.
- **Mécanismes sans équivalent** : surveillants, moteurs de session, réserves de worktrees et modes d’absence sont remplacés par la supervision, les copies de travail et l’application compagnon d’Infinitary.
- **Dossiers sur d’autres ordinateurs** : les dossiers distants accessibles par SSH sont mentionnés sans être lus ; ajoutez cet ordinateur dans [Vos autres ordinateurs](/fr/your-other-computers/) pour le migrer aussi.

Arrêter `kunchenguid/firstmate` ou supprimer son dossier reste toujours votre propre étape une fois les travaux en cours terminés.

## Ce qui remplace vos anciennes commandes {#what-replaces-your-old-commands}

Infinitary n’exécute pas les commandes de `kunchenguid/firstmate`.
La plupart n’ont plus d’utilité ici, et pour le reste, vous le demandez à votre second avec vos propres mots.
Si vous en envoyez une par habitude, votre second vous dit quoi faire à la place.

| Ancienne commande | Dans Infinitary |
| --- | --- |
| `/bearings` | Ouvrez **Tâches** pour voir ce qui est en cours, ce qui vous attend et ce qui vient ensuite, ou demandez à votre second où en sont les choses. |
| `/ahoy` | Inutile : votre pile de cartes vous montre déjà une décision à la fois. |
| `/afk` | Inutile : le travail continue en votre absence, et les cartes arrivent dans l’[app du téléphone](/fr/iphone-and-ipad/). |
| `/quiet` | Inutile : seules les cartes qui ont besoin de vous vous parviennent. |
| `/stow` | Inutile : votre conversation et vos tâches sont conservées. Pour garder une préférence, dites-la à votre second avec vos propres mots. |
| `/lavish-url` | Inutile : chaque [carte](/fr/cards-and-decisions/) est déjà l’équivalent d’un artefact Lavish. |
| `/updatefirstmate` | Inutile : Infinitary cherche lui-même ses mises à jour, et Réglages → **Général** [les affiche](/fr/update-and-remove/). |

## Projets d’une organisation qui limite les apps {#projects-in-an-organization-that-limits-apps}

Une organisation GitHub peut limiter les apps qui ouvrent ses projets privés, et GitHub les cache à Infinitary jusqu’à ce que l’organisation l’approuve.
La carte de la migration regroupe ces projets par organisation : la question ne vous est posée qu’une fois pour chacune, quel que soit son nombre de projets.
Il y a deux façons de continuer :

- L’un des propriétaires de l’organisation approuve Infinitary sur sa page GitHub.
  Un membre peut le leur demander sur la même page.
- Vous choisissez **Utiliser GitHub CLI** dans Réglages → **Intégrations**, sur l’ordinateur où les projets s’exécutent.

Tant que GitHub n’ouvre pas un projet, son travail reste dans `kunchenguid/firstmate`, qui continue de fonctionner.
Pour l’authentification unique et pour une tâche qui ne peut pas démarrer, voir [Une organisation qui bloque Infinitary](/fr/projects/#an-organization-that-blocks-infinitary).

## Désactiver le guide {#turning-the-runbook-off}

Le guide **Migrer depuis kunchenguid/firstmate** est activé par défaut dans Réglages → **Guides**.
Désactivez-le si vous ne prévoyez pas de migrer depuis `kunchenguid/firstmate` ; voir [Guides](/fr/runbooks/).
