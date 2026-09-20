# Plome-APP

Aplicacion movil sin conexion para apoyar trabajos de plomeria. Incluye conversion entre pulgadas y milimetros, administracion de paquetes de corte, seguimiento de piezas y almacenamiento de disenos.

## Tecnologia

- React e Ionic
- Capacitor para Android
- SQLite mediante SQL.js, persistido localmente
- TypeScript

## Desarrollo

```bash
npm install
npm run dev
```

La aplicacion se abre en `http://localhost:5173`.

## Compilacion

```bash
npm run build
npx cap sync android
```

El proyecto nativo se encuentra en `android/` y puede abrirse con Android Studio.

## Datos

Los datos se guardan localmente en el dispositivo. La aplicacion permite exportar e importar respaldos que incluyen paquetes, piezas y disenos.

Desarrollado por **DVC-Legend Software**.
