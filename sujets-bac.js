/* Sujets de bac corrigés (spécialité NSI).
   La section « Épreuves » affiche ce tableau. Pour ajouter un sujet, ajoute un objet dans BAC_SUJETS :

   {
     id: "2024-metropole-j1",          // identifiant unique, sans espace
     annee: 2024,
     session: "Juin",                  // facultatif : Juin, Septembre, Secours...
     centre: "Métropole",              // Métropole, Amérique du Nord, Polynésie, Asie...
     jour: "Jour 1",                   // facultatif
     duree: "3 h 30",                  // facultatif
     themes: ["POO", "SQL"],           // facultatif : étiquettes affichées sur la carte
     lien: {                           // facultatif : liens vers les PDF officiels
       sujet: "https://exemple.fr/sujet.pdf",
       corrige: "https://exemple.fr/corrige.pdf"
     },
     exercices: [
       {
         numero: 1,
         titre: "Piles et POO",
         points: 4,                    // facultatif
         themes: ["Piles", "POO"],     // facultatif
         enonce: "Texte de l'énoncé.\n\nUne ligne vide sépare deux paragraphes.\n\n```python\ndef f(x):\n    return x\n```",
         corrige: "Texte du corrigé, avec la même mise en forme que l'énoncé."
       }
     ]
   }

   Mise en forme acceptée dans enonce et corrige : paragraphes (ligne vide entre deux),
   `code en ligne`, **gras**, listes (lignes qui commencent par "- ") et blocs de code ```python ... ```.
   Tant que le tableau est vide, la page affiche un message d'attente. */
window.BAC_SUJETS = [];
