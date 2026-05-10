// server.js
const express = require("express");
const path = require("path");
const QRCode = require("qrcode");
const bodyParser = require("body-parser");
//const { randomUUID } = require("crypto");
const sqlite3 = require("sqlite3").verbose();
const PDFDocument = require("pdfkit");
const fs = require("fs");

function generateCertificateCode() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `CRT-2026-${suffix}`;
}

const app = express();
const PORT = process.env.PORT || 3000;

// Caminho do arquivo do banco SQLite
const DB_PATH = path.join(__dirname, "certificados.db");

// ==========================
// 1. CONFIGURAR SQLITE
// ==========================

const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error("Erro ao conectar no SQLite:", err.message);
  } else {
    console.log("Conectado ao banco SQLite:", DB_PATH);
  }
});

// cria tabela se não existir
db.serialize(() => {
  db.run(
    `CREATE TABLE IF NOT EXISTS certificados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      nome TEXT NOT NULL,
      curso TEXT NOT NULL,
      data TEXT NOT NULL,
      valido INTEGER NOT NULL DEFAULT 1,
      criado_em TEXT NOT NULL
    );`,
    (err) => {
      if (err) {
        console.error("Erro ao criar tabela certificados:", err.message);
      } else {
        console.log("Tabela certificados OK (existe ou foi criada).");
      }
    }
  );
});

// ==========================
// 2. CONFIG BÁSICA DO EXPRESS
// ==========================

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Servir arquivos estáticos da pasta public
app.use(express.static(path.join(__dirname, "public")));

// ==========================
// 3. ROTA: GERAR CERTIFICADO
// ==========================
//
// POST /api/certificados
// body: { nome, curso, data }
// retorna: { code, validationUrl, qrDataUrl, pdfUrl }
//
app.post("/api/certificados", async (req, res) => {
  try {
    const { nome, curso, data } = req.body;

    if (!nome || !curso || !data) {
      return res
        .status(400)
        .json({ error: "Nome, curso e data são obrigatórios." });
    }

    // Gera um código único
    const code = generateCertificateCode(); // 12 caracteres; pode mudar pra 8, 10, etc.
    const criadoEm = new Date().toISOString();

    // Salva no banco
    db.run(
      `INSERT INTO certificados (code, nome, curso, data, valido, criado_em)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [code, nome, curso, data, criadoEm],
      function (err) {
        if (err) {
          console.error("Erro ao inserir certificado no banco:", err.message);
          return res
            .status(500)
            .json({ error: "Erro ao salvar certificado no banco." });
        }

        // URL base (ajuste depois para seu domínio real, se for hospedar)
        const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;

        const validationUrl = `${baseUrl}/validar.html?code=${encodeURIComponent(
          code
        )}`;

        // Gera o QR Code da URL de validação
        QRCode.toDataURL(validationUrl, (err, qrDataUrl) => {
          if (err) {
            console.error("Erro ao gerar QR Code:", err);
            return res
              .status(500)
              .json({ error: "Erro ao gerar QR Code do certificado." });
          }

          // URL para baixar o PDF do certificado
          const pdfUrl = `${baseUrl}/api/certificados/${encodeURIComponent(
            code
          )}/pdf`;

          return res.json({
            code,
            validationUrl,
            qrDataUrl,
            pdfUrl,
          });
        });
      }
    );
  } catch (err) {
    console.error("Erro ao gerar certificado:", err);
    return res.status(500).json({ error: "Erro interno ao gerar certificado." });
  }
});

// ==========================
// 4. ROTA: VALIDAR CERTIFICADO (API)
// ==========================
//
// GET /api/validar?code=...
//
app.get("/api/validar", (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.status(400).json({ error: "Código não informado." });
  }

  db.get(
    `SELECT code, nome, curso, data, valido FROM certificados WHERE code = ?`,
    [code],
    (err, row) => {
      if (err) {
        console.error("Erro ao consultar certificado:", err.message);
        return res
          .status(500)
          .json({ error: "Erro ao consultar certificado no banco." });
      }

      if (!row) {
        return res
          .status(404)
          .json({ valido: false, mensagem: "Certificado não encontrado." });
      }

      if (row.valido !== 1) {
        return res.json({
          valido: false,
          mensagem: "Certificado inválido ou revogado.",
        });
      }

      return res.json({
        valido: true,
        mensagem: "Certificado válido.",
        dados: {
          code: row.code,
          nome: row.nome,
          curso: row.curso,
          data: row.data,
        },
      });
    }
  );
});

// ==========================
// 5. ROTA: GERAR PDF DO CERTIFICADO
// ==========================
//
// GET /api/certificados/:code/pdf
//
// Gera um PDF com os dados do certificado + QR Code da validação
//
app.get("/api/certificados/:code/pdf", (req, res) => {
  const { code } = req.params;

  if (!code) {
    return res.status(400).send("Código não informado.");
  }

  db.get(
    `SELECT code, nome, curso, data, valido FROM certificados WHERE code = ?`,
    [code],
    async (err, row) => {
      if (err) {
        console.error("Erro ao buscar certificado para PDF:", err.message);
        return res
          .status(500)
          .send("Erro ao buscar certificado no banco de dados.");
      }

      if (!row) {
        return res.status(404).send("Certificado não encontrado.");
      }

      if (row.valido !== 1) {
        return res.status(400).send("Certificado inválido ou revogado.");
      }

      try {
        const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;
        const validationUrl = `${baseUrl}/validar.html?code=${encodeURIComponent(
          row.code
        )}`;

        // Gera QR Code como DataURL e converte pra buffer
        const qrDataUrl = await QRCode.toDataURL(validationUrl);
        const qrBase64 = qrDataUrl.split(",")[1];
        const qrBuffer = Buffer.from(qrBase64, "base64");

        // Cabeçalhos da resposta
        res.setHeader(
          "Content-Disposition",
          `inline; filename="certificado-${row.code}.pdf"`
        );
        res.setHeader("Content-Type", "application/pdf");

        // Cria o PDF com margens definidas
        const doc = new PDFDocument({
          size: "A4",
          margins: {
            top: 80,
            bottom: 60,
            left: 80,
            right: 60,
          },
        });

        doc.pipe(res);

        // ======================
        // LOGO (se existir)
        // ======================
        const logoPath = path.join(__dirname, "public", "logo.png");
        if (fs.existsSync(logoPath)) {
          doc.image(logoPath, doc.page.margins.left, doc.page.margins.top - 40, {
            width: 100,
          });
        }

        // ======================
        // TÍTULO
        // ======================
        doc
          .fontSize(20)
          .font("Helvetica-Bold")
          .text("CERTIFICADO DE CONCLUSÃO", {
            align: "center",
          });

        doc.moveDown(2);

        // ======================
        // TEXTO PADRÃO
        // ======================
        doc
          .fontSize(12)
          .font("Helvetica")
          .text("Certificamos que ", { continued: true })
          .font("Helvetica-Bold")
          .text(row.nome, { continued: true })
          .font("Helvetica")
          .text(" concluiu com êxito o curso ", { continued: true })
          .font("Helvetica-Bold")
          .text(row.curso, { continued: true })
          .font("Helvetica")
          .text(", realizado em ", { continued: true })
          .font("Helvetica-Bold")
          .text(row.data, { continued: true })
          .font("Helvetica")
          .text(
            ", atendendo à carga horária e aos requisitos estabelecidos pela organização."
          );

        doc.moveDown(2);

        doc
          .fontSize(12)
          .font("Helvetica")
          .text(
            "Este certificado é válido e pode ser verificado através do código abaixo ou pela leitura do QR Code."
          );

        doc.moveDown(2);

        // ======================
        // BLOCO DE DADOS + QR
        // ======================

        // Guarda Y de início do bloco
        const startY = doc.y;

        // Título do bloco
        doc
          .fontSize(12)
          .font("Helvetica-Bold")
          .text("Dados do Certificado", { underline: true });

        doc.moveDown(1);

        // Cálculo de layout
        const pageWidth = doc.page.width;
        const { left, right } = doc.page.margins;
        const contentWidth = pageWidth - left - right;

        const qrSize = 140; // tamanho do QR
        const gap = 20;     // espaço entre texto e QR

        const textWidth = contentWidth - qrSize - gap;
        const textX = left;
        const qrX = pageWidth - right - qrSize;

        // Posição Y do texto do bloco
        const textY = doc.y;

        // Texto com largura limitada à coluna esquerda
        doc
          .fontSize(11)
          .font("Helvetica")
          .text(`Nome: ${row.nome}`, textX, textY, { width: textWidth })
          .moveDown(0.5)
          .text(`Curso: ${row.curso}`, { width: textWidth })
          .moveDown(0.5)
          .text(`Data: ${row.data}`, { width: textWidth })
          .moveDown(0.5)
          .text(`Código do Certificado: ${row.code}`, { width: textWidth });

        const endTextY = doc.y;

        // QR alinhado na mesma faixa vertical, à direita
        const qrY = startY + 20;

        doc.image(qrBuffer, qrX, qrY, {
          fit: [qrSize, qrSize],
        });

        // Cursor desce além do bloco maior (texto x QR)
        const afterBlockY = Math.max(endTextY, qrY + qrSize);
        doc.y = afterBlockY + 30;

        doc.moveDown(1);

        // ======================
        // RODAPÉ (LINK + ASSINATURA)
        // ======================
        doc
          .fontSize(10)
          .font("Helvetica-Oblique")
          .text(`Para validar este certificado, acesse: ${validationUrl}`, {
            align: "left",
          });

        doc.moveDown(3);

        doc
          .fontSize(11)
          .font("Helvetica")
          .text("_________________________________________", {
            align: "left",
          });
        doc.text("Assinatura / Responsável", {
          align: "left",
        });

        doc.end();
      } catch (error) {
        console.error("Erro ao gerar PDF do certificado:", error);
        return res.status(500).send("Erro ao gerar PDF do certificado.");
      }
    }
  );
});

// ==========================
// 6. OPCIONAL: ROTA PARA REVOGAR (AINDA SEM LOGIN)
// ==========================
//
// POST /api/revogar
// body: { code }
//
app.post("/api/revogar", (req, res) => {
  const { code } = req.body;

  if (!code) {
    return res.status(400).json({ error: "Código não informado." });
  }

  db.run(
    `UPDATE certificados SET valido = 0 WHERE code = ?`,
    [code],
    function (err) {
      if (err) {
        console.error("Erro ao revogar certificado:", err.message);
        return res
          .status(500)
          .json({ error: "Erro ao revogar certificado no banco." });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: "Certificado não encontrado." });
      }

      return res.json({ mensagem: "Certificado revogado com sucesso." });
    }
  );
});

// ==========================
// 7. INICIAR SERVIDOR
// ==========================

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});