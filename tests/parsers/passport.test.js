import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePassport } from "../../src/parsers/passport.parser.js";

describe("Passport MRZ Parser", () => {
  it("should correctly parse 2-line ICAO MRZ passport data", () => {
    const rawText = `
PASPOR / PASSPORT
REPUBLIK INDONESIA
P<IDNPRATAMA<<DIMAS<<<<<<<<<<<<<<<<<<<<<<<<<<
A1234567<3IDN9508155M3008152<<<<<<<<<<<<<<04
    `;

    const result = parsePassport(rawText);

    assert.equal(result.countryCode, "IDN");
    assert.equal(result.surname, "PRATAMA");
    assert.equal(result.givenNames, "DIMAS");
    assert.equal(result.passportNumber, "A1234567");
    assert.equal(result.nationality, "IDN");
    assert.equal(result.dateOfBirth, "1995-08-15");
    assert.equal(result.sex, "M");
    assert.equal(result.expiryDate, "2030-08-15");
  });

  it("should handle empty or invalid text without crashing", () => {
    const result = parsePassport("Sample text without any MRZ line");
    assert.deepEqual(result, {});
  });
  it("should combine the visual zone with a damaged MRZ and distrust failing check digits", () => {
    // Full-page OCR (visual zone) followed by the separately-read MRZ strip; MRZ line 1 lost its
    // "P" and "I", and the sample document's MRZ dates are filler that fail the check digits.
    const rawText = [
      "S| TCL PENGELUARAN | DATE OF ISSUE",
      "MAMA LENGKAP / FULL NAME",
      "SRIKANDI AYU",
      "KEWARGANEGARAAN | NATIONALITY",
      "INDONESIA",
      "TGL. LAHIR | DATE OF BIRTH KELAMIN / SEX",
      "17 AUG 2007 P/F",
      "TEMPAT LAHIR | PLACE OF BIRTH :",
      "JAKARTA",
      "1OL. HABIS BERLAKU / DATE OF EXPIRY",
      "17 AUG 2024 5 1 417 AUG 2034",
      "NIK | NATIONAL ID NO. 7 KANTOR YANG MENGEL UARKAN / ISSUING OFFICE",
      "1234565708170001 JAKARTA PUSAT",
      "",
      "5<DNAYU<<SRIKANDJ<<<SS<SSSSSSSSSSSS",
      "00000000<1 IDN1234567F890123456789123456789",
    ].join("\n");

    assert.deepEqual(parsePassport(rawText), {
      countryCode: "IDN",
      surname: "AYU",
      givenNames: "SRIKANDI",
      fullName: "SRIKANDI AYU",
      passportNumber: "00000000",
      nationality: "IDN",
      dateOfBirth: "2007-08-17",
      expiryDate: "2034-08-17",
      sex: "F",
      mrzValid: false,
      nationalityName: "INDONESIA",
      placeOfBirth: "JAKARTA",
      dateOfIssue: "2024-08-17",
      issuingOffice: "JAKARTA PUSAT",
      nik: "1234565708170001",
    });
  });

  it("should still read the visual zone when the MRZ is unreadable", () => {
    const rawText = [
      "MAMA LENGKAP / FULL NAME PAR ;",
      "SRIKANDI AYU ne) | |",
      "KEWARGANEGARAAN | NATIONALITY IL. ,",
      "J | INDONESIA Ee |",
      "Ls Ng ' 2 8 TOL LAHIR | DATE OF BIRTH KELAMIN / SEX",
      "A 17AUG 2007 P/F",
      "PN i JAKARTA mn f=)",
      "Bea an aaa a g SAL PENGELUARAN | DATE OF ISSUE odogdoo, TOL. HABIS BERLAKU / DATE OF EXPIRY |",
      "17AUG 2024 | | 17AUG 2034",
      "NIK | NATIONAL ID NO. iL KANTOR YANG MENGELUARKAN 1 ISSUING OFFICE",
      "LE 1234565708170001 JAKARTA PUSAT",
      "P=IDNAY.UZ<SRIKANDJ<==S=ss<ssssSSSSssssisan |",
    ].join("\n");

    const result = parsePassport(rawText);

    assert.equal(result.fullName, "SRIKANDI AYU");
    assert.equal(result.dateOfBirth, "2007-08-17");
    assert.equal(result.dateOfIssue, "2024-08-17");
    assert.equal(result.expiryDate, "2034-08-17");
    assert.equal(result.sex, "F");
    assert.equal(result.issuingOffice, "JAKARTA PUSAT");
    assert.equal(result.nik, "1234565708170001");
  });

  it("should trust the MRZ when its check digits pass and ignore invalid dates", () => {
    // Real ICAO specimen (Utopia): all three check digits are valid.
    const result = parsePassport(
      ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"].join("\n")
    );

    assert.equal(result.surname, "ERIKSSON");
    assert.equal(result.givenNames, "ANNA MARIA");
    assert.equal(result.passportNumber, "L898902C3");
    assert.equal(result.dateOfBirth, "1974-08-12");
    assert.equal(result.expiryDate, "2012-04-15");
    assert.equal(result.sex, "F");
    assert.equal(result.mrzValid, true);
  });
});
