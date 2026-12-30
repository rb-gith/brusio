# Brusio

A simple noise meter for your phone. See the level live and, if you like, compare two sounds. Works offline, no account. English and Italian. (*Brusio* is Italian for a background hum.)

**Open it:** https://rb-gith.github.io/brusio/ → in Chrome, ⋮ → Install app.

## How it works

- **Start** and see the level in dB, a graph of the last 30 seconds, and min, average and max.
- **Compare (optional):** measure the first sound for 10–20 seconds, tap Compare, get the second sound ready, tap Start. Brusio shows how much louder or quieter it is, with both sounds on the same graph. Under 3 dB it says "About the same". Stop turns the microphone off and keeps the result on screen; Repeat second measures another sound against the same first one.
- **Save picture:** after Stop or Pause, save the graph and numbers as an image, with names for the sounds if you like.
- **Pause** turns the microphone off. So does leaving the app.

## About the numbers

Every phone's microphone is different, so the values are **approximate**. Use Brusio to compare sounds with the same phone, not for official measurements. Levels are A-weighted with a 1-second "slow" response. The average is the plain average of the levels, so one short bang counts little (it is not the LAeq of a professional meter).

## Privacy

The sound is measured live on the phone. It is never recorded, saved or sent. A picture of the graph is saved only when you ask. Apart from that, only the language choice is stored (`brusio-settings`).

## Files

`index.html`, `styles.css`, `lang.js` (words in EN/IT), `app.js`, `meter.js` (turns sound into a level), `sw.js` (offline helper), `manifest.webmanifest`, `icons/`.

---

# Brusio (italiano)

Un semplice fonometro per il telefono. Guarda il livello dal vivo e, se vuoi, confronta due suoni. Funziona offline, senza account.

- **Inizia** e vedi il livello in dB, il grafico degli ultimi 30 secondi, min, media e max.
- **Confronta (facoltativo):** misura il primo suono, tocca Confronta, prepara il secondo, tocca Inizia, poi Stop. Il risultato resta sullo schermo.
- **Salva immagine:** dopo Stop o Pausa, salva grafico e numeri come immagine.
- I valori sono **approssimativi**: vanno bene per confrontare con lo stesso telefono, non per misure ufficiali.
- Il suono non viene mai registrato, salvato o inviato.

made by gionzana · ☕ [buy me a coffee](https://buymeacoffee.com/gionzana) — find more [apps by me](https://rb-gith.github.io/)
