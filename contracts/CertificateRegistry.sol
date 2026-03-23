// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract CertificateRegistry {

    struct Certificate {
        bytes32 pdfHash;
        string studentName;
        string studentId;
        string courseName;
        string institutionName;
        string grade;
        uint256 issuedAt;
        bool isValid;
        address issuedBy;
    }

    address public owner;
    mapping(bytes32 => Certificate) private certificates;
    mapping(address => bool) public authorizedIssuers;
    uint256 public totalCertificates;

    event CertificateIssued(
        bytes32 indexed certHash,
        bytes32 pdfHash,
        string studentName,
        string courseName,
        string institutionName,
        uint256 issuedAt
    );

    event CertificateRevoked(bytes32 indexed certHash);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier onlyAuthorized() {
        require(authorizedIssuers[msg.sender] || msg.sender == owner, "Not authorized");
        _;
    }

    constructor() {
        owner = msg.sender;
        authorizedIssuers[msg.sender] = true;
    }

    function addIssuer(address issuer) public onlyOwner {
        authorizedIssuers[issuer] = true;
    }

    // Store hash on blockchain
    function issueCertificate(
        bytes32 pdfHash,
        string memory studentName,
        string memory studentId,
        string memory courseName,
        string memory institutionName,
        string memory grade,
        string memory uniqueId
    ) public onlyAuthorized returns (bytes32) {

        bytes32 certHash = keccak256(abi.encodePacked(
            pdfHash, studentName, courseName, institutionName, uniqueId
        ));

        require(!certificates[certHash].isValid, "Already exists");

        certificates[certHash] = Certificate({
            pdfHash: pdfHash,
            studentName: studentName,
            studentId: studentId,
            courseName: courseName,
            institutionName: institutionName,
            grade: grade,
            issuedAt: block.timestamp,
            isValid: true,
            issuedBy: msg.sender
        });

        totalCertificates++;

        emit CertificateIssued(
            certHash, pdfHash, studentName,
            courseName, institutionName, block.timestamp
        );

        return certHash;
    }

    // Retrieve hash from blockchain
    function verifyCertificate(bytes32 certHash) public view returns (
        bool isValid,
        bytes32 pdfHash,
        string memory studentName,
        string memory studentId,
        string memory courseName,
        string memory institutionName,
        string memory grade,
        uint256 issuedAt
    ) {
        Certificate memory cert = certificates[certHash];
        return (
            cert.isValid,
            cert.pdfHash,
            cert.studentName,
            cert.studentId,
            cert.courseName,
            cert.institutionName,
            cert.grade,
            cert.issuedAt
        );
    }

    // Check if uploaded PDF hash matches stored hash
    function verifyPdfHash(bytes32 certHash, bytes32 uploadedPdfHash) public view returns (bool) {
        Certificate memory cert = certificates[certHash];
        return cert.isValid && cert.pdfHash == uploadedPdfHash;
    }

    function revokeCertificate(bytes32 certHash) public onlyAuthorized {
        require(certificates[certHash].isValid, "Not found");
        certificates[certHash].isValid = false;
        emit CertificateRevoked(certHash);
    }
}
