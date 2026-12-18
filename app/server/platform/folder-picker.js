'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { WIN:win } = require('../shared/constants');
const { runProcess } = require('../shared/proc');
let picking=false;
async function pickFolder(initialDir=''){
  if(!win)throw Error('请直接粘贴项目路径');
  if(picking)throw Error('文件夹选择窗口已打开，请在桌面或任务栏查看');
  picking=true;
  try{
    const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const raw=typeof initialDir==='string'?initialDir.trim().replace(/^["']|["']$/g,''):'';
    const init=/^[a-z]:[\\/]/i.test(raw)&&fs.existsSync(raw)?raw:'';
    const script=[
"$ProgressPreference='SilentlyContinue'",
"[Console]::OutputEncoding=[Text.UTF8Encoding]::new()",
"Add-Type -AssemblyName System.Windows.Forms",
"$src=@'",
"using System;",
"using System.Runtime.InteropServices;",
"public static class DuoFolderPicker {",
"  [DllImport(\"shell32.dll\", CharSet = CharSet.Unicode, PreserveSig = false)]",
"  static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);",
"  [ComImport, Guid(\"DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7\")] class FileOpenDialogRCW {}",
"  [ComImport, Guid(\"42f85136-db7e-439c-85f1-e4075d135fc8\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
"  interface IFileOpenDialog {",
"    [PreserveSig] int Show(IntPtr parent);",
"    void SetFileTypes(uint c, IntPtr rg); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);",
"    void Advise(IntPtr p, out uint c); void Unadvise(uint c); void SetOptions(uint fos); void GetOptions(out uint fos);",
"    void SetDefaultFolder(IShellItem psi); void SetFolder(IShellItem psi); void GetFolder(out IShellItem ppsi);",
"    void GetCurrentSelection(out IShellItem ppsi); void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n);",
"    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t);",
"    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t); void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string l);",
"    void GetResult(out IShellItem ppsi); void AddPlace(IShellItem psi, int fdap); void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string e);",
"    void Close(int hr); void SetClientGuid(ref Guid g); void ClearClientData(); void SetFilter(IntPtr f);",
"  }",
"  [ComImport, Guid(\"43826D1E-E718-42EE-BC55-A1E261C37BFE\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
"  interface IShellItem {",
"    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);",
"    void GetParent(out IShellItem ppsi); void GetDisplayName(uint s, [MarshalAs(UnmanagedType.LPWStr)] out string n);",
"    void GetAttributes(uint m, out uint a); void Compare(IShellItem psi, uint h, out int o);",
"  }",
"  public static string Pick(IntPtr owner, string initial, string title) {",
"    var dlg = (IFileOpenDialog)new FileOpenDialogRCW();",
"    uint opts; dlg.GetOptions(out opts);",
"    dlg.SetOptions(opts | 0x20u | 0x40u | 0x800u);",
"    if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);",
"    if (!string.IsNullOrEmpty(initial)) {",
"try { var iid = typeof(IShellItem).GUID; IShellItem item; SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out item); if (item != null) dlg.SetFolder(item); } catch {}",
"    }",
"    if (dlg.Show(owner) == 0) { IShellItem res; dlg.GetResult(out res); string p; res.GetDisplayName(0x80058000u, out p); return p; }",
"    return \"\";",
"  }",
"}",
"'@",
"$f=New-Object System.Windows.Forms.Form; $f.TopMost=$true; $f.ShowInTaskbar=$false; $f.Width=1; $f.Height=1; $f.StartPosition='CenterScreen'; $f.Opacity=0; $f.Show(); $f.Activate()",
"try {",
"  Add-Type -TypeDefinition $src -Language CSharp",
"  $picked=[DuoFolderPicker]::Pick($f.Handle, $env:DUORUN_INIT, '选择项目文件夹（可在地址栏直接输入路径）')",
"  if($picked){[Console]::WriteLine($picked)}",
"} catch {",
"  $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='选择需要协作处理的单个项目文件夹'",
"  if($env:DUORUN_INIT -and (Test-Path $env:DUORUN_INIT)){$d.SelectedPath=$env:DUORUN_INIT}",
"  if($d.ShowDialog($f) -eq 'OK'){[Console]::WriteLine($d.SelectedPath)}",
"} finally { $f.Close() }"
    ].join("\n");
    const enc=Buffer.from(script,'utf16le').toString('base64');
    const result=await runProcess([ps],['-NoProfile','-STA','-EncodedCommand',enc],{cwd:os.homedir(),timeoutMs:120000,env:{...process.env,DUORUN_INIT:init}});
    return result.out.trim();
  }finally{picking=false}
}
module.exports={pickFolder};
