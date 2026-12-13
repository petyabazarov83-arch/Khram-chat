# ХРАМ — native app

Flutter-клиент для Android. Он использует тот же сервер и базу, что и веб-версия.

## Локальная сборка
```bash
cd native_app
flutter create --platforms=android .
flutter pub get
flutter run --dart-define=KHRAM_API_BASE_URL=https://khram-chat-production.up.railway.app
flutter build apk --debug --dart-define=KHRAM_API_BASE_URL=https://khram-chat-production.up.railway.app
```

Можно указать тестовый сервер через KHRAM_API_BASE_URL.

## Первый этап
Вход и регистрация, безопасное хранение токена, Socket.IO, контакты и группы, текстовая история и отправка сообщений, поиск по UID, личные звонки через существующий LiveKit API.

Это ранний native MVP, не публичный релиз. Перед бетой требуются тесты на реальных телефонах, групповые звонки, уведомления в фоне, медиа, профиль, восстановление доступа, безопасность и политика конфиденциальности.
