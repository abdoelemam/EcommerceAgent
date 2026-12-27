# ==========================================
# 1. Build Stage
# ==========================================
FROM node:20-alpine AS builder

WORKDIR /app

# تثبيت أدوات البناء اللازمة لـ bcrypt وأي حزم أصلية
RUN apk add --no-cache python3 make g++

# نسخ ملفات الحزم أولاً للاستفادة من الـ Cache
COPY package*.json tsconfig.json ./

# تثبيت كافة الاعتماديات (بما فيها الـ devDependencies للبناء)
RUN npm ci

# نسخ كود المشروع وعمل Build
COPY . .
RUN npm run build

# ==========================================
# 2. Production Stage
# ==========================================
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000

# تثبيت الاعتماديات الخاصة بالإنتاج فقط
COPY package*.json ./
RUN apk add --no-cache python3 make g++ \
    && npm ci --omit=dev \
    && apk del python3 make g++

# نسخ الملفات المترجمة من مرحلة البناء
COPY --from=builder /app/dist ./dist

# إنشاء مستخدم غير الـ root لزيادة الأمان
USER node

EXPOSE 5000

CMD ["node", "dist/index.js"]
