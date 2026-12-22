import { startApp } from './app.js';

startApp();

// The 3D hall is optional: booking in 2D must work even if it cannot load.
import('./theatre.js')
  .then(({ initTheatre }) => initTheatre())
  .catch(error => {
    console.warn('3D недоступно:', error);
    document.getElementById('theatre-view').hidden = true;
    document.getElementById('map-2d').hidden = false;
    document.getElementById('view-3d').disabled = true;
    document.getElementById('hall-help').textContent = '3D недоступно. Выбирай место на схеме 2D.';
  });
