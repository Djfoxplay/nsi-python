/* pwa.js : enregistre le service worker (mode hors ligne) et propose la mise à jour.
   Le service worker ne tourne qu'en HTTPS ou sur localhost : ouvert par double-clic (file://), le site
   fonctionne comme avant, sans mode hors ligne. */
(function () {
  'use strict';
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;

  let miseAJourDemandee = false;

  // La page ne se recharge que si l'élève a accepté la mise à jour : jamais pendant un exercice
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (miseAJourDemandee) location.reload();
  });

  function proposerMiseAJour(worker) {
    if (document.getElementById('update-toast')) return;
    const toast = document.createElement('div');
    toast.id = 'update-toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('data-testid', 'update-toast');
    const texte = document.createElement('p');
    texte.className = 'toast-text';
    texte.textContent = 'Une nouvelle version du site est prête.';
    const maj = document.createElement('button');
    maj.type = 'button';
    maj.className = 'toast-btn toast-btn-main';
    maj.textContent = 'Mettre à jour';
    maj.addEventListener('click', () => {
      miseAJourDemandee = true;
      maj.disabled = true;
      worker.postMessage({ type: 'SKIP_WAITING' });
    });
    const plusTard = document.createElement('button');
    plusTard.type = 'button';
    plusTard.className = 'toast-btn';
    plusTard.textContent = 'Plus tard';
    plusTard.addEventListener('click', () => toast.remove());
    toast.append(texte, maj, plusTard);
    document.body.append(toast);
  }

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(reg => {
      // Une version attend déjà (onglet resté ouvert pendant un déploiement)
      if (reg.waiting && navigator.serviceWorker.controller) proposerMiseAJour(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nouveau = reg.installing;
        if (!nouveau) return;
        nouveau.addEventListener('statechange', () => {
          if (nouveau.state === 'installed' && navigator.serviceWorker.controller) proposerMiseAJour(nouveau);
        });
      });
      // Onglet ouvert longtemps : on vérifie de temps en temps s'il existe une nouvelle version
      setInterval(() => { reg.update().catch(() => {}); }, 60 * 60 * 1000);
    }).catch(() => { /* le site marche très bien sans mode hors ligne */ });
  });
})();
