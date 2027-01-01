// WHAT A COMPANY KEEPS ON ORBIT WEB'S OWN DISK (0.9.1, ADR 0068): what its work handed in, the changes its reviews were
// about, its mirrors of the company's repositories, the sign-ins of the databases it was let read. Whoever keeps some of it
// says what it is and removes it; the deletion asks all of them, and the account's own files -- its chats', its research
// library's, its AI connections' keys -- are nobody's here.
export const COMPANY_FILES = Symbol("COMPANY_FILES");

export interface CompanyFiles {
  // What they are, in the words the owner reads when they could not be removed.
  readonly companyFiles: string;
  // All of the company's that it keeps, gone from the disk. Asked again, it finds nothing and says nothing.
  removeCompanys(orbitId: string): Promise<void>;
}
