import JSZip from "jszip";

export const SAMPLE_INFO_NAME = "示例资料.txt";

export const SAMPLE_INFO = [
  "姓名：示例甲",
  "手机：13800138000",
  "邮箱：example@example.com",
  "地址：示例市示例路 1 号",
  "单位：示例学堂",
  "职位：校对",
  "血型：A",
].join("\n");

export const SAMPLE_TEMPLATE_NAME = "报名表.txt";

export const SAMPLE_TEMPLATE = [
  "报名表",
  "",
  "姓名：{{姓名}}",
  "联系电话：{{手机}}",
  "邮箱：{{邮箱}}",
  "通信地址：{{地址}}",
  "所在单位：{{单位}}",
  "职务：{{职位}}",
  "血型：{{血型}}",
].join("\n");

export const SAMPLE_DOCX_NAME = "登记卡.docx";

export async function buildSampleDocx(): Promise<Uint8Array> {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>姓名：{{</w:t></w:r><w:r><w:t>姓名</w:t></w:r><w:r><w:t>}}</w:t></w:r></w:p>
    <w:p><w:r><w:t>手机：{{手机}}</w:t></w:r></w:p>
  </w:body>
</w:document>`;
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file("word/document.xml", documentXml);
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}
