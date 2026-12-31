# Read and continue a story on your phone

<!-- ore:uses data.scope branches.ownership turns.editing -->

On the computer running ORE, sign in locally and open **Settings → Access → Phone access**. Choose **Turn on phone access**. To prepare the phone first, use **Prepare a phone while access is off** and create the certificate.

1. Under **Set up a new phone**, transfer this installation's public root certificate directly to the phone. Only the downloaded `.crt` belongs there.
2. On iPhone, install the profile and enable full trust under **Settings → General → About → Certificate Trust Settings**. On Android, look for **Install a certificate → CA certificate**.
3. Join the same local network, scan the desktop QR code, sign in and bookmark the HTTPS hostname. If local discovery fails, try the current HTTPS IPv4 address under **Can’t connect?**. Check the address and root before entering a password if a certificate warning appears.

The server must stay running. Check the branch on each device. The same branch shares a saved draft. Full backup creation, key-bearing profile exports and browser wipes require the computer's local session.

Ordinary address changes can keep the same root. Replacing the authority requires removing the old root and installing the new one on each phone. Deleting it turns off LAN access. A portable content backup excludes the private issuing identity.
