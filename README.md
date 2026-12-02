# TTS TOP 10 GT 2026

Aplikacja do obsługi drużynowego turnieju tenisa stołowego w systemie ABC–XYZ. Liczy sety, mecze drużynowe, tabele grup i drabinkę. Mecze puszcza się na bieżąco, wybierając wolny stół.

## Uruchomienie

Wymagany jest Node.js 22 albo nowszy.

```bash
npm install
cp .env.example .env
npm run dev
```

W `.env` wklej `MONGODB_URI` z MongoDB Atlas (Connect → Drivers). Lokalnie może to też być `mongodb://127.0.0.1:27017/team-tournament`.

Panel organizatora jest na [http://localhost:5173/logowanie](http://localhost:5173/logowanie), tablica publiczna na [http://localhost:5173](http://localhost:5173). API nasłuchuje na porcie 8787.

Przy pierwszym starcie baza dostaje przykład: 10 szkół, dwie kategorie, dwie grupy po pięć drużyn, sety do dwóch wygranych, pięć gier, osiem stołów, 9 grudnia 2026 od 9:00.

Konta lokalne:

| Login | Hasło | Rola |
| --- | --- | --- |
| admin | admin123 | administrator |
| glowny | glowny123 | sędzia główny |
| sedzia1 | sedzia1123 | sędzia |
| sedzia2 | sedzia2123 | sędzia |

Gotowa wersja bez Vite:

```bash
npm run build
npm start
```

Serwer podaje wtedy i API, i zbudowany interfejs z katalogu `public`.

## Wdrożenie na Vercel

Vercel nie trzyma bazy. Turniej jest w MongoDB Atlas, a Vercel serwuje aplikację.

1. Na [cloud.mongodb.com](https://cloud.mongodb.com) utwórz darmowy klaster (M0 wystarczy).
2. Database Access: dodaj użytkownika z hasłem. Hasło nie może zawierać znaków, których nie zakodujesz w adresie — najprościej użyć liter i cyfr.
3. Network Access: dodaj `0.0.0.0/0`, żeby funkcje Vercela mogły się połączyć.
4. Connect → Drivers. Skopiuj connection string i dopisz na końcu nazwę bazy, na przykład `mongodb+srv://USER:PASSWORD@cluster.mongodb.net/team-tournament?retryWrites=true&w=majority`.
5. Wypchnij projekt na GitHuba albo w katalogu projektu uruchom `npx vercel`.
6. W ustawieniach projektu Vercel ustaw Framework Preset na **Express**. Build command zostaw `npm run build`.
7. Dodaj zmienną `MONGODB_URI` z tym connection stringiem, dla Production i Preview. Opcjonalnie `MONGODB_DB=team-tournament`, jeśli nazwy nie ma w adresie.
8. Wdróż. Pierwsze wejście tworzy kolekcje i przykładowy turniej.

Adres z Vercela otwiera tablicę. Panel jest pod `/logowanie`. Konta startowe są takie same jak lokalnie (`admin` / `admin123`). Przed prawdziwym turniejem zmień hasła — strona jest wtedy publiczna w internecie.

## Co da się ustawić

- 1, 2 albo 4 grupy
- osobna liczba drużyn w każdej kategorii, nie mniejsza niż liczba grup
- sety best of 1, 3 albo 5
- mecz drużynowy na 3, 5, 7 albo 9 gier
- 3–12 zawodników w składzie, z edycją imion i nazwisk
- mecze o miejsca od piątego włączane osobno
- liczba stołów

Kolejność gier jest zapisana w konfiguracji turnieju. Dla pięciu gier jest to A–X, B–Y, C–Z, A–Y, a przy remisie B–X. Set kończy się na 11 z przewagą dwóch punktów. Puste pole nie jest wynikiem 0:0.

## Sprawdzenie

```bash
npm test
npm run typecheck
npm run build
```

## Ograniczenia

To narzędzie hali, a nie regulamin PZTS. Jedna baza trzyma jeden turniej. Nie ma zmian zawodnika w trakcie meczu ani debla. Pełny remis po wszystkich kryteriach rozstrzyga sędzia główny. Przy nierównych grupach wolny los jest BYE, bez fikcyjnych setów 11:0. Miejsca poza prostą drabinką przy czterech grupach mogą być wspólne. Odczyt API w sieci lokalnej jest otwarty, zapis wymaga zalogowania.
