# دليل نشر المشروع بالكامل عبر Docker على سيرفر VPS 🚀

هذا الدليل يشرح لك خطوة بخطوة كيفية رفع مشروعك (الباك إند + الفرونت إند + قاعدة بيانات MongoDB) وتشغيله بالكامل على سيرفر VPS (مثل DigitalOcean, Hetzner, AWS, Linode, Hostinger) بنظام تشغيل **Ubuntu 22.04 أو 24.04**.

---

## 1. هيكل المشروع على السيرفر (Folder Structure)

على السيرفر، سنقوم بوضع المشروعين بجوار بعضهما كما هو الحال محلياً:

```text
/home/ubuntu/ecommerce/
│
├── EcommercePro/              <-- كود الباك إند
│   ├── Dockerfile
│   ├── docker-compose.yml
│   └── config/
│       └── .env
│
└── frontecommerce/            <-- كود الفرونت إند
    └── Dockerfile
```

---

## 2. الخطوة الأولى: الدخول إلى السيرفر عبر SSH

افتح الـ Terminal (أو PowerShell في ويندوز) واكتب:
```bash
ssh root@YOUR_SERVER_IP
# أو لو عندك مستخدم آخر مثل ubuntu:
# ssh ubuntu@YOUR_SERVER_IP
```
> استبدل `YOUR_SERVER_IP` برقم الـ IP الخاص بسيرفرك.

---

## 3. الخطوة الثانية: تحديث السيرفر وتثبيت Docker

انسخ والصق هذه الأوامر على السيرفر لتحديث النظام وتثبيت دوكر الرسمي:

```bash
# 1. تحديث الحزم
sudo apt update && sudo apt upgrade -y

# 2. تثبيت الحزم المطلوبة
sudo apt install -y curl git ufw

# 3. تثبيت Docker باستخدام الاسكريبت الرسمي السريع
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh

# 4. التأكد من عمل دوكر بنجاح
docker --version
docker compose version
```

---

## 4. الخطوة الثالثة: تجهيز المجلد ونقل الكود

أنشئ مجلد المشروع وادخل إليه:
```bash
mkdir -p /home/ubuntu/ecommerce
cd /home/ubuntu/ecommerce
```

### الطريقة الموصى بها (عبر GitHub):
قم برفع الكود على GitHub، ثم اسحبه على السيرفر:
```bash
git clone https://github.com/your-username/EcommercePro.git
git clone https://github.com/your-username/frontecommerce.git
```

---

## 5. الخطوة الرابعة: ضبط ملف البيئة (.env) للباك إند

ادخل على فولدر الباك إند وأنشئ ملف `.env`:
```bash
cd /home/ubuntu/ecommerce/EcommercePro
nano config/.env
```

الصق المتغيرات الخاصة بك:
```env
PORT=5000
DB_Url=mongodb://mongo:27017/EcommercePro

Salt_Rounds=10
EMAIL_SERVICE_PASS=your_email_password
EMAIL_SERVICE_USER=your_email@gmail.com

access_signiture_user=your_access_signature_user
access_signiture_admin=your_access_signature_admin
refresh_signiture_user=your_refresh_signature_user
refresh_signiture_admin=your_refresh_signature_admin

WEB_CLIENT_ID=your_google_client_id

AWS_REGION=eu-north-1
AWS_ACCESS_KEY_ID=your_aws_key
AWS_SECRET_ACCESS_KEY=your_aws_secret
BUCKET_NAME=your_bucket_name

PAYMOB_API_KEY=your_paymob_api_key
PAYMOB_INTEGRATION_ID=your_integration_id
PAYMOB_IFRAME_ID=your_iframe_id
PAYMOB_HMAC=your_paymob_hmac

CLOUDINARY_CLOUD_NAME=your_cloudinary_name
CLOUDINARY_API_KEY=your_cloudinary_key
CLOUDINARY_API_SECRET=your_cloudinary_secret

RESEND_API_KEY=your_resend_key
```
> اضغط `CTRL + O` ثم `Enter` للحفظ، ثم `CTRL + X` للخروج.

---

## 6. الخطوة الخامسة: تشغيل المشروع بالكامل بضغطة زر 🎉

من داخل فولدر `EcommercePro` (حيث يوجد ملف `docker-compose.yml`):

```bash
docker compose up -d --build
```

### ماذا يفعل هذا الأمر؟
1. يبني حاوية الباك إند (TypeScript -> Dist).
2. يبني حاوية الفرونت إند (Next.js Standalone).
3. ينزل حاوية MongoDB 7.0 الرسمية.
4. يربط الخدمات مع بعضها في شبكة داخلية آمنة.
5. يعمل في الخلفية (`-d`).

---

## 7. الخطوة السادسة: التأكد من أن كل شيء يعمل

لمعرفة حالة الحاويات (Containers):
```bash
docker compose ps
```
يجب أن ترى 3 حاويات حالتها `Up`:
- `ecommerce-mongo`
- `ecommerce-backend`
- `ecommerce-frontend`

لمشاهدة السجلات والـ Logs لأي خطأ:
```bash
# مشاهدة كل الـ logs في الوقت الفعلي:
docker compose logs -f

# أو مشاهدة logs الباك إند فقط:
docker compose logs -f backend

# أو مشاهدة logs الفرونت فقط:
docker compose logs -f frontend
```

يمكنك الآن فتح المتصفح والدخول على:
- الفرونت إند: `http://YOUR_SERVER_IP:3000`
- الباك إند: `http://YOUR_SERVER_IP:5000`

---

## 8. الخطوة السابعة (اختياري لكن احترافي): ربط دومين وشهادة SSL (HTTPS)

بدل استخدام أرقام المنافذ والـ IP، يمكنك تشغيل **Nginx** وتفعيل شهادة أمان مجانية:

```bash
# 1. تثبيت Nginx و Certbot
sudo apt install -y nginx certbot python3-certbot-nginx

# 2. إنشاء ملف إعدادات لـ Nginx
sudo nano /etc/nginx/sites-available/ecommerce
```

الصق الإعداد التالي (مع استبدال `yourdomain.com` بدومينك):
```nginx
# الفرونت إند (الموقع الرئيسي)
server {
    server_name yourdomain.com www.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}

# الباك إند (الـ API)
server {
    server_name api.yourdomain.com;

    location / {
        proxy_pass http://localhost:5000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

تفعيل الإعداد وإعادة تشغيل Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/ecommerce /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

الحصول على شهادة SSL مجاناً بضغطة زر:
```bash
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com -d api.yourdomain.com
```

---

## 9. أهم أوامر دوكر التي ستحتاجها دائماً (Cheat Sheet)

| الأمر | الوظيفة |
|---|---|
| `docker compose up -d --build` | إعادة بناء وتشغيل التعديلات في الخلفية |
| `docker compose stop` | إيقاف كل الخدمات مؤقتاً |
| `docker compose start` | إعادة تشغيل الخدمات المتوقفة |
| `docker compose down` | إيقاف وحذف الحاويات (مع الحفاظ التام على بيانات الداتابيز) |
| `docker compose restart backend` | إعادة تشغيل الباك إند فقط |
| `docker compose restart frontend` | إعادة تشغيل الفرونت إند فقط |
| `docker compose logs -f` | متابعة الأخطاء والـ Console في الوقت الفعلي |
| `docker system prune -f` | تنظيف الذاكرة والصور القديمة لتوفير مساحة السيرفر |
