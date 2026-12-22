# Доступ к Docker в Ubuntu

Открой обычный терминал Ubuntu и выполни команды чтения:

```bash
docker context show
id -nG
getent group docker
stat -Lc '%A %U %G %n' /var/run/docker.sock
docker info --format '{{.ServerVersion}}'
```

На проверенном хосте контекст default, сокет принадлежит root:docker с правами 0660,
а у пользователя в текущем сеансе отсутствует группа docker. Доступ к сокету даёт
управление системным демоном с полномочиями уровня root. Оставь права сокета 0660.

Если администратор одобрил постоянный доступ для твоей доверенной учётной записи
на этой машине, он может добавить её в существующую группу командой
`sudo usermod -aG docker "$USER"` из терминала этой учётной записи.
Затем полностью выйди из сеанса Ubuntu, войди снова и заново открой VS Code.
Проверь `id -nG`, затем повтори `docker info` и запусти `docker compose up --build`
в каталоге проекта. [Инструкция Docker для Linux](https://docs.docker.com/engine/install/linux-postinstall/).

Если выдавать доступ к системному демону нельзя, обсуди с администратором
пользовательский демон в режиме [Docker Rootless](https://docs.docker.com/engine/security/rootless/).
