# Shen Key-Bank — بانک کلید گردشی برای OpenCode روی اندروید/Termux

اگر چند کلید API از یک سرویس داری و می‌خواهی OpenCode وقتی به محدودیت خورد
خودش بی‌صدا برود سراغ کلید بعدی (بدون اینکه سشن بمیرد یا تو کاری کنی)، این
پکیج همان ساختار را روی گوشی خودت می‌سازد.

## نصب (یک خط)

```bash
bash shen-bank-install.sh
```

یا اگر پوشه‌ی کامل را داری:

```bash
bash shen-keybank/install.sh --yes
```

نصب‌کننده خودش Node را چک می‌کند، اسکریپت‌ها را در `~/.config/keybank` می‌گذارد،
`~/.bashrc` را برای اجرای خودکار وصله می‌کند، و یک watchdog هر ۵ دقیقه با cron
می‌سازد.

## اضافه کردن پرووایدر

```bash
shen-bank provider add nvidia --base https://integrate.api.nvidia.com/v1 --catalog nvidia
shen-bank key add nvidia nvapi-XXXX
```

- هر API سازگار با OpenAI کار می‌کند (`--base` را عوض کن).
- کاتالوگ‌های آماده: `nvidia, groq, gemini, openrouter, mistral, pollinations, llm7, numes, opencode, apinex`
- اگر مدل‌هایت در کاتالوگ نبود:
  ```bash
  shen-bank models sync myapi 131072
  ```
  (لیست را از `GET /v1/models` خود سرویس می‌خواند)
- پورت خودکار انتخاب می‌شود (از 8100) یا با `--port 8200`.

## چطور کار می‌کند

```
OpenCode ──► 127.0.0.1:81xx (bank-proxy) ──► upstream
                    │
                    └─ کلیدها: KEYS="k1,k2,k3…"
```

- `429/401/402/403/408/409/425/5xx` → همان درخواست با کلید بعدی تکرار می‌شود.
- cooldown **به تفکیک (کلید، مدل)** است؛ کلید خواب‌رفته برای مدل دیگر آزاد است.
- اگر همه کلیدها خواب باشند، بانک داخل همان درخواست تا سقف
  `PROXY_MAX_WAIT_MS` صبر می‌کند و بعد دوباره تلاش می‌کند → کلاینت ۴۲۹ نمی‌بیند.
- استریم SSE واقعی است (توکن‌به‌توکن).
- OpenCode فقط `apiKey: "bank-managed"` را می‌بیند؛ کلید واقعی در کانفیگ نیست.

تنظیم بودجه/تایم‌اوت هر پرووایدر:

```bash
~/.config/keybank/tuning/<provider>-proxy.env
# PROXY_MAX_WAIT_MS=45000
# PROXY_TIMEOUT_MS=600000
```

## دستورهای روزمره

```bash
shen-bank status              # کدام بانک بالا است
shen-bank health              # تعداد کلید، کلید فعال، cooldownها
shen-bank key add nvidia K2   # کلید جدید، فوری اعمال می‌شود
shen-bank key list nvidia     # کلیدهای ماسک‌شده
shen-bank restart nvidia
shen-bank log nvidia 60
shen-bank doctor
```

نام‌های قدیمی هم کار می‌کنند: `termux-proxies.sh`, `keybank.sh`, `bank-watchdog.sh`.

## نکته‌های مهم

- ترتیب گردش = ترتیب کلیدها در `KEYS="..."`. `key add` به آخر اضافه می‌کند.
- فایل کلیدها `600` و پوشه‌ها `700` هستند؛ دست نزن.
- بعد از تغییر کانفیگ، OpenCode را ری‌استارت کن. اگر با `opencode pair --remote`
  سرور گوشی است، کانفیگ همان سمت سرور (Termux) عوض می‌شود و کلاینت اندروید
  مدل‌های جدید را بعد از اتصال مجدد می‌بیند.
- کاتالوگ‌ها نمونه‌اند؛ اگر مدلی روی اکانتت ۴۰۴ داد یعنی entitlement نداری —
  از `models/<provider>.json` حذفش کن.

## حذف

```bash
shen-bank down
rm -rf ~/.config/keybank ~/.local/bin/shen-bank
# خط cron و بلوک autostart در ~/.bashrc را هم پاک کن
```
