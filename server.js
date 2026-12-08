  // ===== 1. ИМПОРТЫ =====
  import cors from "cors"; // разрешает фронтенду с другого адреса (origin) обращаться к серверу
  import express from "express"; // фреймворк для сервера и маршрутов
  import { randomUUID } from "node:crypto"; // генерирует уникальные id
  import { existsSync, readFile, readFileSync, writeFile, writeFileSync } from "node:fs" // работа с файлами (readFile и writeFile не используются)
  import session from "express-session"; // сессии: сервер помнит, кто вошел
  import { randomBytes } from "node:crypto"; // случайные байты для секрета сессии
  import bcrypt from "bcryptjs"; // хеширование паролей
  import { fileURLToPath } from "node:url"; // превращает file:// URL в обычный путь

  const app = express(); // создаем приложение

  // ===== 2. СТАТИЧЕСКИЕ ФАЙЛЫ =====
  // путь к папке public рядом с этим файлом
  const publicMappe = fileURLToPath(new URL("./public/", import.meta.url));
  app.use(express.static(publicMappe)); // отдает HTML/CSS/JS из public без логина

  // ===== 3. ХРАНЕНИЕ СООБЩЕНИЙ =====
  const meldingerFil = "./meldinger.json"; // файл вместо базы данных (путь от папки запуска)
  if (!existsSync(meldingerFil)) {
    writeFileSync(meldingerFil, "[]", "utf8") // если файла нет, создаем с пустым массивом
  }
  // читаем файл один раз при старте и превращаем JSON-текст в массив
  let meldinger = JSON.parse(readFileSync(meldingerFil, "utf8"));

  // записывает весь список в файл (null, 2 = читаемые отступы)
  function lagreMeldinger(liste = meldinger) {
    writeFileSync(meldingerFil, JSON.stringify(liste, null, 2), "utf8");
  }

  // ===== 4. CORS, JSON, СЕССИИ (middleware) =====
  const corsConfig = {
    origin: [ // только этим адресам браузер разрешит читать ответы
      "http://localhost:5173",
      "http://10.100.0.162:5173"
    ],
    credentials: true, // разрешает отправлять cookie
    methods: ["GET", "POST", "PATCH", "DELETE"], // разрешенные методы
    allowedHeaders: ["Content-Type"] // разрешенные заголовки
  };

  app.use(cors(corsConfig)); // включаем CORS
  app.use(express.json({ limit: "10kb" })); // читает JSON в req.body, не больше 10 КБ; должно стоять до маршрутов

  app.use(session({
    secret: randomBytes(32).toString("hex"), // ключ для подписи cookie; новый при каждом запуске
    resave: false, // не сохранять сессию, если она не менялась
    saveUninitialized: false, // не создавать пустые сессии для гостей
    cookie: {
      httpOnly: true, // JavaScript в браузере не может прочитать cookie (защита при XSS)
      sameSite: "lax", // cookie не уходит с POST/PATCH/DELETE с чужих сайтов (защита от CSRF)
      secure: false // cookie идет и по HTTP; в продакшене с HTTPS нужно true
    }
  }));

  // ===== 5. ПРОВЕРКА ТЕКСТА =====
  // возвращает текст ошибки, а если все хорошо, пустую строку
  function tekstFeil(tekst, tekstMaks = 500) {
    if (typeof tekst !== "string") return "Tekst må være en string" // не строка
    if (!tekst.trim()) return "Tekst må fylles ut" // пусто или одни пробелы
    if (tekst.trim().length > tekstMaks) return "Bruk maks 500 tegn." // слишком длинно
    return "";
  }

  // ===== 6. ХРАНЕНИЕ ПОЛЬЗОВАТЕЛЕЙ =====
  const brukereFil = "./brukere.json";
  if (!existsSync(brukereFil)) {
    writeFileSync(brukereFil, "[]", "utf8") // создаем пустой файл
  }
  let brukere = JSON.parse(readFileSync(brukereFil, "utf8")); // загружаем пользователей в память

  // сохраняет весь список пользователей
  function lagreNyBruker(liste = brukere) {
    writeFileSync(brukereFil, JSON.stringify(liste, null, 2), "utf8")
  }

  // ===== 7. РЕГИСТРАЦИЯ =====
  app.post("/registrer", (req, res, next) => {
    const { brukernavn, passord } = req.body ?? {}; // ?? {} спасает, если тела нет
    // имя: 3–20 символов, только a-z, цифры и _
    if (typeof brukernavn !== "string" || !/^[a-z0-9_]{3,20}$/i.test(brukernavn)) {
      return res.status(400).json({ feil: "Bruk 3–20 bokstaver (a–z), tall eller _." });
    }
    // пароль: минимум 12 символов; bcrypt учитывает только первые 72 байта
    if (typeof passord !== "string" || passord.length < 12 ||
        Buffer.byteLength(passord, "utf8") > 72) {
      return res.status(400).json({ feil: "Passord: minst 12 tegn, maks 72 byte." });
    }
    const navn = brukernavn.toLowerCase(); // Anna и anna это один пользователь
    if (brukere.some(b => b.brukernavn === navn)) {
      return res.status(409).json({ feil: "Navnet er opptatt." }); // 409 = конфликт
    }
    try {
      const passordHash = bcrypt.hashSync(passord, 12); // хеш с солью, cost 12; сам пароль не храним
      const bruker = { id: randomUUID(), brukernavn: navn, passordHash };
      const nyListe = [...brukere, bruker]; // копия списка + новый пользователь
      lagreNyBruker(nyListe); // сначала пишем в файл
      brukere = nyListe; // и только после успеха меняем память
      res.status(201).json({ melding: "Brukeren er registrert." }); // 201 = создано
    } catch (feil) { next(feil); } // передаем в обработчик ошибок
  });

  // ===== 8. ВХОД =====
  app.post("/login", (req, res, next) => {
    const { brukernavn, passord } = req.body ?? {};
    // проверка типов и длины до дорогого bcrypt
    if (typeof brukernavn !== "string" || typeof passord !== "string" ||
        passord.length < 12 || Buffer.byteLength(passord, "utf8") > 72) {
      return res.status(401).json({ feil: "Feil brukernavn eller passord." });
    }
    const bruker = brukere.find(b => b.brukernavn === brukernavn.toLowerCase());
    // compareSync сравнивает пароль с хешем; ошибка одинаковая, чтобы не говорить, что именно неверно
    if (!bruker || !bcrypt.compareSync(passord, bruker.passordHash)) {
      return res.status(401).json({ feil: "Feil brukernavn eller passord." });
    }
    req.session.regenerate(feil => { // новый id сессии (защита от session fixation)
      if (feil) return next(feil);
      req.session.brukerId = bruker.id; // запоминаем, кто вошел
      req.session.innlogget = new Date().toISOString(); // время входа
      req.session.save(feil => { // сохраняем сессию до ответа
        if (feil) return next(feil);
        res.json({ bruker: bruker.brukernavn });
      });
    });
  });

  // ===== 9. ВЫХОД =====
  app.post("/logout", (req, res, next) => {
    req.session.destroy(feil => { // удаляем сессию на сервере
      if (feil) return next(feil);
      res.clearCookie("connect.sid"); // удаляем cookie в браузере (имя по умолчанию)
      res.json({ melding: "Logget ut" });
    });
  });

  // ===== 10. КТО Я =====
  app.get("/meg", (req, res) => {
    const bruker = brukere.find(b => b.id === req.session.brukerId);
    res.set("Cache-Control", "no-store"); // личные данные не кешировать
    if (!bruker) {
      return res.status(401).json({ feil: "Du er ikke logget inn." });
    }
    // отдаем только безопасные поля, без passordHash
    res.json({
      id: bruker.id,
      brukernavn: bruker.brukernavn,
      rolle: bruker.rolle ?? "bruker", // если роли нет, обычный пользователь
      innlogget: req.session.innlogget
    });
  });

  // ===== 11. ЗАЩИТА /meldinger =====
  // выполняется перед всеми маршрутами, начинающимися с /meldinger
  app.use("/meldinger", (req, res, next) => {
    const bruker = brukere.find(b => b.id === req.session.brukerId);
    if (!bruker) {
      return res.status(401).json({ feil: "Du må logge inn." }); // 401 = не вошел
    }
    req.bruker = bruker; // передаем пользователя дальше
    next(); // идем к следующему обработчику
  });

  // ===== 12. CRUD СООБЩЕНИЙ =====
  // READ: весь список
  app.get("/meldinger", (req, res) => {
    res.json(meldinger);
  });

  // READ: одно сообщение; :id попадает в req.params.id
  app.get("/meldinger/:id", (req, res) => {
    const melding = meldinger.find(m => m.id === req.params.id);
    if (!melding) {
      return res.status(404).json({ beskjed: "Fant ikke meldingen." });
    }
    res.json(melding);
  });

  // CREATE: новое сообщение
  app.post("/meldinger", (req, res, next) => {
    const tekst = req.body?.tekst; // ?. не даст упасть, если body нет
    const feil = tekstFeil(tekst);
    if (feil) {
      return res.status(400).json({ beskjed: feil });
    }
    const melding = {
      id: randomUUID(),
      avsender: req.bruker.brukernavn, // автор берется из сессии, клиент не может подделать
      tekst: tekst.trim(), // без пробелов по краям
      opprettet: new Date().toISOString()
    };
    try {
      meldinger.push(melding); // добавляем в массив
      lagreMeldinger(); // пишем в файл
      console.log("Mottatt:", melding);
      res.status(201).json({
        beskjed: "Meldingen er mottatt!",
        melding: melding
      });
    } catch (feil) {
      next(feil);
    }
  });

  // UPDATE: изменить может только автор
  app.patch("/meldinger/:id", (req, res, next) => {
    const melding = meldinger.find(m => m.id === req.params.id);
    if (!melding) {
      return res.status(404).json({ beskjed: "Fant ikke meldingen." });
    }
    if (melding.avsender !== req.bruker.brukernavn) {
      return res.status(403).json({ beskjed: "Du kan bare endre egne meldinger." }); // 403 = нет прав
    }
    const tekst = req.body?.tekst;
    const feil = tekstFeil(tekst);
    if (feil) {
      return res.status(400).json({ beskjed: feil });
    }
    // копия сообщения с новым текстом и временем редактирования
    const endret = {
      ...melding, tekst: tekst.trim(), redigertTidspunkt: new Date().toISOString()
    };
    // новый список, где старое сообщение заменено
    const nyListe = meldinger.map(m =>
      m.id === req.params.id ? endret : m
    );
    try {
      lagreMeldinger(nyListe); // сначала файл
      meldinger = nyListe; // потом память
      res.json({ beskjed: "Meldingen er endret.", melding: endret });

    } catch (feil) {
      next(feil);
    }
  })

  // DELETE: удалить может автор или админ
  app.delete("/meldinger/:id", (req, res, next) => {
    const melding = meldinger.find(m => m.id === req.params.id);
    if (!melding) {
      return res.status(404).json({ beskjed: "Fant ikke meldingen." });
    }
    const egenMelding = melding.avsender === req.bruker.brukernavn;
    const erAdmin = req.bruker.rolle === "admin";
    if (!egenMelding && !erAdmin) {
      return res.status(403).json({ beskjed: "Du kan bare slette egne meldinger." });
    }
    const nyListe = meldinger.filter(m => m.id !== req.params.id); // все, кроме удаляемого
    try {
      lagreMeldinger(nyListe);
      meldinger = nyListe;
      res.json({ beskjed: "Meldingen er slettet." });
    } catch (feil) {
      next(feil);
    }
  });

  // ===== 13. ОШИБКИ =====
  // сюда попадают запросы, не подошедшие ни к одному маршруту
  app.use((req, res) => {
    res.status(404).json({ beskjed: "Ruten ikke finnes." });
  });

  // общий обработчик ошибок: Express узнает его по 4 параметрам
  app.use((feil, req, res, next) => {
    if (feil.type === "entity.parse.failed") { // сломанный JSON
      return res.status(400).json({ beskjed: "Ugyldig JSON" })
    }
    if (feil.type === "entity.too.large") { // тело больше 10 КБ
      return res.status(413).json({ beskjed: "For mye data." });
    }
    console.error(feil); // подробности только в консоль сервера
    res.status(500).json({ beskjed: "En serverfeil oppstod." }) // клиенту без деталей
  });
