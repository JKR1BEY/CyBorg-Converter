# الرتب وحدود الاستخدام اليومية

الحدود **مطفية افتراضياً**. البرنامج المنشور بيضل بلا حدود وبلا أي واجهة إلها لحد ما تخلي `LIMITS_ENABLED` بـ `true`.

## تغيير الأرقام

كل شي بملف واحد: [`src/limits/config.js`](src/limits/config.js).

| الإعداد | شو بيعمل |
|---|---|
| `LIMITS_ENABLED` | `true` بيشغّل الحدود والبطاقة والإشعار |
| `RANKS` | اسم كل رتبة وحدّها اليومي. `null` = غير محدود، و`0` = ممنوع |
| `FALLBACK_RANK` | الرتبة اللي منرجع لها عند الانقطاع أو انتهاء الاشتراك |
| `UPGRADE_URL` | رابط `https` لصفحة الدعم. طول ما هو فاضي، زر «ترقية إلى داعم» مخفي |

الرتب الحالية:

| الرتبة | تحويل باليوم | تحميل باليوم |
|---|---|---|
| `member` عضو | 2 | 1 |
| `supporter` داعم | 5 | 3 |
| `dev` مطور | غير محدود | غير محدود |

لإضافة رتبة: ضيف سطر بـ `RANKS`، ورجّع مفتاحها من الـ provider.

بطاقة «الاستخدام اليومي» بترسم نقطة لكل محاولة حسب هالأرقام. إذا الحد أكبر من 10 بيطلع رقم متل `7 / 20` بدل النقاط.

## تجربة كل رتبة

متغيرات البيئة هاي بتشتغل من المصدر بس (`app.isPackaged === false`)، والنسخة المبنية بتتجاهلها. سكّر البرنامج من أيقونة الساعة أولاً، وبعدها:

```powershell
$env:CONVERTER_LIMITS = '1'
$env:CONVERTER_RANK = 'supporter'   # member أو supporter أو dev
npm start
```

- للرجوع: `Remove-Item Env:CONVERTER_LIMITS, Env:CONVERTER_RANK`
- `CONVERTER_LIMITS='0'` بيطفي الحدود حتى لو `LIMITS_ENABLED` شغّالة.
- عدّاد التجربة بملف منفصل: `%APPDATA%\FileConverter\usage-dev.json`. احذفه والبرنامج مسكّر لتبلّش من صفر.

الاختبارات: `npm run test:limits` للقواعد (وهو جزء من `npm test`)، و`npm run test:e2e:limits` على البرنامج الحقيقي.

## ربط رتبة المستخدم

1. اعمل ملف، مثلاً `src/limits/my-provider.js`، فيه صنف بيرث من `EntitlementProvider`:

   ```js
   const { EntitlementProvider } = require('./entitlement');

   class MyProvider extends EntitlementProvider {
     async getEntitlement() {
       const account = await fetchAccount(); // طريقتك
       return {
         rank: account.rank,           // مفتاح من RANKS
         expiresAt: account.expiresAt, // ميلي ثانية، أو null إذا ما بينتهي
       };
     }

     // ناديها لما تعرف إن الرتبة تغيرت (تسجيل دخول، ترقية، …)
     onAccountUpdated() {
       this.notifyChanged();
     }
   }

   module.exports = { MyProvider };
   ```

2. اربطه بمكان واحد: دالة `createEntitlementProvider()` بـ [`src/limits/index.js`](src/limits/index.js):

   ```js
   function createEntitlementProvider() {
     return new MyProvider();
   }
   ```

ما في شي تاني بيتغير.

- `getEntitlement()` بتنّادى قبل كل عملية وعند كل عرض، فخزّن النتيجة عندك إذا مصدرها الشبكة. المهلة 5 ثواني.
- إذا رمت خطأ، أو تأخرت، أو رجّعت رتبة غير معروفة، أو `expiresAt` مرّ وقته: المستخدم «عضو» لحد ما ترجع سليمة.
- إذا بدك مشترك ما ينزل لعضو بسبب انقطاع قصير، رجّع آخر نتيجة مؤكدة من جوّا الـ provider لمدة أنت بتحددها.

## نقل العدّاد لسيرفر

ورّث من `UsageStore` ([`src/limits/usage-store.js`](src/limits/usage-store.js)) ونفّذ `read` و`reserve` و`settle`؛ الشروط مكتوبة فوق الصنف. اربطه بـ `createUsageStores()` بنفس `index.js`:

```js
function createUsageStores(local) {
  return { store: new ServerUsageStore(), fallbackStore: local };
}
```

`read` ممكن ترجّع كمان `reserved` (كم محاولة شغّالة هلأ)، فنقطتها بالبطاقة بتنبض. بدونها بتطلع مطفية لحد ما تخلص العملية.

إذا انقطع السيرفر، العملية بتنحسب على المخزن المحلي وبحد «عضو». لازم السيرفر كمان يلغي الحجوزات القديمة لحاله، لأن البرنامج ممكن ينقطع قبل `settle`.

## كيف بينحسب

- كل ملف بينختار = تحويل واحد، ومنها ضغط الملفات ودمج الصور: ضغط 3 ملفات بـ ZIP واحد = 3 تحويلات. مجلد واحد أو أرشيف واحد = تحويل واحد.
- إذا الملفات أكتر من المتبقي، ما بيبلّش ولا ملف.
- الحجز بيصير قبل نافذة الحفظ. النجاح بيثبّته، والفشل والإلغاء بيرجّعوه. إذا نجح جزء من الملفات بينحسب الناجح بس.
- إذا البرنامج انسكّر فجأة، الحجز العالق بيرجع بالتشغيل الجاي.
- التجديد عند منتصف الليل بتوقيت الجهاز. عملية بلّشت قبله بتنحسب على اليوم القديم.
- إرجاع الساعة ما بيجدد الرصيد. إذا تقدّمت الساعة بالغلط لتاريخ بعيد واستُعمل البرنامج وقتها، الرصيد ما بيتجدد لحد هداك التاريخ؛ الحل حذف `%APPDATA%\FileConverter\usage.json` والبرنامج مسكّر.
- ملف استخدام تالف: بينحفظ باسم `usage.json.corrupt` والعدّ بيبلّش من صفر.

## حدود هالنظام

العدّاد حالياً ملف على جهاز المستخدم، والكود منشور. اللي بيحذف الملف أو بيعدّله أو بيعدّل الكود بيتجاوز الحد. المنع الحقيقي بيحتاج `UsageStore` على سيرفر.
