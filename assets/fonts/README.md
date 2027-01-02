# IBM Plex Sans Arabic

خط واجهة البرنامج. الملفات من مستودع [Google Fonts](https://github.com/google/fonts/tree/main/ofl/ibmplexsansarabic) بدون تعديل،
ورخصته SIL Open Font License 1.1 (`OFL.txt`) بتسمح بتوزيعه مع البرنامج. بعد أي تبديل للخط: `npx electron scripts/make-update-card.js`.

## التخصيص

- الملف الوحيد للتحكم: `assets/fonts/fonts.json` (العائلة + الأوزان + الملفات).
- أو بدّل المجلد كامل عبر متغيّر البيئة `CONVERTER_FONT_DIR`.
- أو حدّد ملف خط واحد عبر `CONVERTER_FONT_FILE`.
- أو حدّد بيانًا مخصّصًا عبر `CONVERTER_FONT_MANIFEST`.

إذا ما كانت ملفات الخط موجودة، التطبيق يرجع تلقائياً لـ `Segoe UI` / `Tahoma`
بدون أي خطأ أو تعطّل.
