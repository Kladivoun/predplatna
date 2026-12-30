# Google přihlášení pro Předplatná

(c) 2026 KeCl v2.19

Služba na Cloudflare Workers drží data o předplatných a vydá je jen po ověření Google účtu. Postup je stejný jako u `kefa-summary-auth`, i Client ID je společné. GitHub token není potřeba.

## 1. Cloudflare: služba

1. V [Cloudflare](https://dash.cloudflare.com/) otevři **Workers & Pages → Create application → GitHub** a vyber repozitář `predplatna`.
2. Název musí být přesně `kefa-predplatna-auth`, kořenový adresář (root directory) `worker`, větev `main`. Pak **Save and Deploy**. Úložiště se založí samo.
3. Ve službě otevři **Settings → Runtime variables and secrets** (ne sekci v části **Builds**), přidej `ALLOWED_EMAIL` s Google účtem, který smí k datům, zaškrtni **Secret** a dej **Deploy**.
4. V **Settings → Build → Build watch paths** nastav `worker/*`, aby se služba nesestavovala při každé změně appky.

Kontrola: `https://kefa-predplatna-auth.kefalin.workers.dev/data` musí bez přihlášení odpovědět „Chybí přihlášení.“

## 2. Přihlášení v appce

Ikona obláčku → **Přihlásit se přes Google**. Appka naposledy načte data ze starého Gistu, nahraje je do služby a GitHub token z prohlížeče odstraní. Gist zůstane na GitHubu jako záloha. Až se přihlásíš na všech zařízeních, token na [GitHubu](https://github.com/settings/tokens) zruš.

## 3. Gmail (jen pro tlačítko Prohledat Gmail)

Ve stejném Google projektu jako Sumarizátor:

1. Zapni [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
2. V [Audience](https://console.cloud.google.com/auth/audience) přidej mezi **Test users** účet, jehož maily chceš prohledávat (jen pokud je stav **Testing**).
3. V [Data Access](https://console.cloud.google.com/auth/scopes) přidej oprávnění `https://www.googleapis.com/auth/gmail.readonly`.

Google při prvním povolení upozorní, že aplikaci neověřil. U vlastní aplikace pro vlastní účet je to v pořádku. Ve stavu Testing je potřeba souhlas po 7 dnech zopakovat.

## Testy

`cd worker && npm test`
