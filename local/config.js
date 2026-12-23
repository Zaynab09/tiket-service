// Настройки интерфейса только для локального запуска: заменяют frontend/public/config.js.
// checkoutUrl открывает браузер, поэтому здесь адрес с localhost, а не имя контейнера.
window.LUMINA_CONFIG = { mode: "api", apiBase: "", holdSeconds: 300, checkoutUrl: "http://localhost:9000/checkout" };
