import express from 'express';
import cors from 'cors';
import { ethers } from 'ethers';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());

// ── STORAGE SETUP ─────────────────────────────────────
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});

// Accept PDF, PNG, JPG
const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'image/jpg'
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only PDF, PNG or JPG files allowed'));
  },
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB max
});

// ── BLOCKCHAIN SETUP ──────────────────────────────────
const RPC_URL = 'http://127.0.0.1:8545';
const CONTRACT_ADDRESS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const ADMIN_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const CONTRACT_ABI = [
  "function issueCertificate(bytes32 pdfHash, string memory studentName, string memory studentId, string memory courseName, string memory institutionName, string memory grade, string memory uniqueId) public returns (bytes32)",
  "function verifyCertificate(bytes32 certHash) public view returns (bool isValid, bytes32 pdfHash, string memory studentName, string memory studentId, string memory courseName, string memory institutionName, string memory grade, uint256 issuedAt)",
  "function verifyPdfHash(bytes32 certHash, bytes32 uploadedPdfHash) public view returns (bool)",
  "function totalCertificates() public view returns (uint256)",
  "event CertificateIssued(bytes32 indexed certHash, bytes32 pdfHash, string studentName, string courseName, string institutionName, uint256 issuedAt)"
];

const provider = new ethers.JsonRpcProvider(RPC_URL);
const adminWallet = new ethers.Wallet(ADMIN_PRIVATE_KEY, provider);
const contract = new ethers.Contract(CONTRACT_ADDRESS, CONTRACT_ABI, adminWallet);

// ── HELPER: Generate SHA-256 hash of any file ─────────
const hashFile = (filePath) => {
  const fileBuffer = fs.readFileSync(filePath);
  const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  return '0x' + hash;
};

// Generate unique cert ID
const generateCertId = () => 'CERT-' + Date.now().toString(36).toUpperCase();

console.log('\n✅ CertChain Backend Starting...');
console.log('📍 Contract:', CONTRACT_ADDRESS);
console.log('👤 Admin:', adminWallet.address);
console.log('📁 Accepts: PDF, PNG, JPG files\n');

// ── ROUTES ────────────────────────────────────────────

// Health check
app.get('/', (req, res) => {
  res.json({ status: '✅ CertChain API Running', contract: CONTRACT_ADDRESS });
});

// Stats
app.get('/api/stats', async (req, res) => {
  try {
    const total = await contract.totalCertificates();
    res.json({ totalCertificates: Number(total) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 1. ISSUE CERTIFICATE ──────────────────────────────
// Admin uploads PDF/PNG + student details
// Generate SHA-256 hash → store on blockchain
app.post('/api/issue', upload.single('pdf'), async (req, res) => {
  try {
    const { studentName, studentId, courseName, institutionName, grade } = req.body;

    if (!studentName || !courseName || !institutionName) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const uniqueId = generateCertId();

    // Step 1: Generate SHA-256 hash of uploaded file
    let fileHash = ethers.ZeroHash;
    if (req.file) {
      fileHash = hashFile(req.file.path);
      console.log(`📄 File: ${req.file.originalname} (${req.file.mimetype})`);
      console.log(`🔐 SHA-256: ${fileHash}`);
    }

    // Step 2: Store hash on blockchain
    console.log(`⛓️  Storing on blockchain for: ${studentName}`);
    const tx = await contract.issueCertificate(
      fileHash,
      studentName,
      studentId || '',
      courseName,
      institutionName,
      grade || '',
      uniqueId
    );

    const receipt = await tx.wait();
    console.log(`✅ Block: ${receipt.blockNumber}`);

    // Get certHash from event
    let certHash = '';
    for (const log of receipt.logs) {
      try {
        const iface = new ethers.Interface(CONTRACT_ABI);
        const parsed = iface.parseLog(log);
        if (parsed && parsed.name === 'CertificateIssued') {
          certHash = parsed.args.certHash;
          break;
        }
      } catch { continue; }
    }

    if (!certHash) {
      certHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ['bytes32', 'string', 'string', 'string', 'string'],
          [fileHash, studentName, courseName, institutionName, uniqueId]
        )
      );
    }

    console.log(`🎓 CertHash: ${certHash}\n`);

    res.json({
      success: true,
      certHash,
      pdfHash: fileHash,
      txHash: tx.hash,
      uniqueId,
      message: 'Certificate issued!'
    });

  } catch (err) {
    console.error('❌ Issue error:', err.message);
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: err.reason || err.message });
  }
});

// ── 2. VERIFY BY CERTIFICATE HASH ────────────────────
app.get('/api/verify/:certHash', async (req, res) => {
  try {
    const { certHash } = req.params;
    const data = await contract.verifyCertificate(certHash);
    const issueTimestamp = Number(data[7]);

    res.json({
      success: true,
      isValid: data[0],
      pdfHash: data[1],
      studentName: data[2],
      studentId: data[3],
      courseName: data[4],
      institutionName: data[5],
      grade: data[6],
      issuedAt: issueTimestamp > 0
        ? new Date(issueTimestamp * 1000).toLocaleDateString('en-US', {
            year: 'numeric', month: 'long', day: 'numeric'
          })
        : 'N/A'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 3. VERIFY BY FILE UPLOAD ONLY — NO HASH NEEDED ───
// Student uploads PDF or PNG certificate
// Backend generates hash → searches ALL blockchain → finds match
app.post('/api/verify-pdf-only', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const fileType = req.file.mimetype;
    console.log(`\n📄 Student uploaded: ${req.file.originalname} (${fileType})`);

    // Step 1: Generate SHA-256 hash of uploaded file
    const uploadedHash = hashFile(req.file.path);
    console.log(`🔐 Generated hash: ${uploadedHash}`);
    fs.unlinkSync(req.file.path);

    // Step 2: Search ALL certificates on blockchain
    console.log(`⛓️  Searching blockchain...`);
    const filter = contract.filters.CertificateIssued();
    const events = await contract.queryFilter(filter);
    console.log(`📊 Checking ${events.length} certificates...`);

    let foundCert = null;
    let foundCertHash = null;

    // Step 3: Compare hash with every stored hash
    for (const event of events) {
      const certHash = event.args.certHash;
      const data = await contract.verifyCertificate(certHash);
      const storedHash = data[1];

      // Step 4: Match found!
      if (data[0] && storedHash === uploadedHash) {
        foundCert = data;
        foundCertHash = certHash;
        console.log(`✅ MATCH! CertHash: ${certHash}`);
        break;
      }
    }

    // No match
    if (!foundCert) {
      console.log(`❌ No match found`);
      return res.json({
        success: true,
        isValid: false,
        uploadedHash,
        message: 'No matching certificate found on blockchain'
      });
    }

    // Match found!
    const issueTimestamp = Number(foundCert[7]);
    res.json({
      success: true,
      isValid: true,
      certHash: foundCertHash,
      uploadedHash,
      storedHash: foundCert[1],
      hashMatch: true,
      studentName: foundCert[2],
      studentId: foundCert[3],
      courseName: foundCert[4],
      institutionName: foundCert[5],
      grade: foundCert[6],
      issuedAt: issueTimestamp > 0
        ? new Date(issueTimestamp * 1000).toLocaleDateString('en-US', {
            year: 'numeric', month: 'long', day: 'numeric'
          })
        : 'N/A'
    });

  } catch (err) {
    console.error('❌ Error:', err.message);
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: err.message });
  }
});

// ── START SERVER ──────────────────────────────────────
const PORT = 5000;
app.listen(PORT, () => {
  console.log(`🚀 CertChain API: http://localhost:${PORT}`);
  console.log(`\n📋 Endpoints:`);
  console.log(`   POST /api/issue            → Issue certificate`);
  console.log(`   GET  /api/verify/:hash     → Verify by hash`);
  console.log(`   POST /api/verify-pdf-only  → Upload PDF/PNG to verify\n`);
});
