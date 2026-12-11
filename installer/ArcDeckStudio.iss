#ifndef StudioVersion
  #error Pass /DStudioVersion=<version> or run scripts\build-installer.ps1.
#endif

[Setup]
AppId={{65135E42-935D-44D9-B60B-1BE04EAC5057}
AppName=ArcDeck Studio
AppVersion={#StudioVersion}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={localappdata}\Programs\ArcDeck Studio
DisableDirPage=no
UsePreviousAppDir=yes
DefaultGroupName=ArcDeck Studio
DisableProgramGroupPage=yes
UsePreviousTasks=yes
DisableStartupPrompt=yes
UninstallDisplayIcon={app}\ArcDeckStudio.exe
SetupIconFile=..\io\arcdeck.ico
OutputDir=..\release
OutputBaseFilename=ArcDeckStudio-Setup-{#StudioVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; The bindings mutex protects an active write. Restart Manager detects running Studio instances.
AppMutex=Local\ArcDeckStudioBindings
SetupMutex=Local\ArcDeckStudioSetup
CloseApplications=yes
RestartApplications=yes

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"

[Files]
Source: "..\release\ArcDeckStudio-win64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\ArcDeck Studio"; Filename: "{app}\ArcDeckStudio.exe"
Name: "{group}\卸载 ArcDeck Studio"; Filename: "{uninstallexe}"
Name: "{userdesktop}\ArcDeck Studio"; Filename: "{app}\ArcDeckStudio.exe"; Tasks: desktopicon

[InstallDelete]
Type: files; Name: "{userdesktop}\ArcDeck Studio.lnk"; Check: RemoveDesktopShortcut

[Run]
Filename: "{app}\ArcDeckStudio.exe"; Description: "启动 ArcDeck Studio"; Flags: postinstall nowait runasoriginaluser; Check: ShouldLaunchStudio

[Code]
const
  WebView2Key = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  StudioWindowClass = 'ArcDeckStudioHost';

var
  DeleteUserData: Boolean;

function HasWebView2Version(RootKey: Integer): Boolean;
var
  Version: String;
  PackedVersion: Int64;
begin
  Result := False;
  if RegQueryStringValue(RootKey, WebView2Key, 'pv', Version) then
    if StrToVersion(Trim(Version), PackedVersion) then
      Result := PackedVersion <> 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not (HasWebView2Version(HKLM32) or HasWebView2Version(HKCU)) then
    Result := '未检测到 Microsoft Edge WebView2 运行时。请从 Microsoft 安装 Evergreen WebView2 Runtime 后，再运行 ArcDeck Studio 安装程序。' + #13#10 +
      'https://developer.microsoft.com/microsoft-edge/webview2/';
end;

function RemoveDesktopShortcut: Boolean;
begin
  Result := (GetPreviousData('DesktopShortcut', '') = 'yes') and not WizardIsTaskSelected('desktopicon');
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  if WizardIsTaskSelected('desktopicon') then
    SetPreviousData(PreviousDataKey, 'DesktopShortcut', 'yes')
  else
    SetPreviousData(PreviousDataKey, 'DesktopShortcut', 'no');
end;

function ShouldLaunchStudio: Boolean;
var
  Index: Integer;
  Switch: String;
begin
  Result := not WizardSilent;
  if WizardSilent then begin
    { Studio currently does not register with RegisterApplicationRestart. }
    for Index := 1 to ParamCount do begin
      Switch := Uppercase(ParamStr(Index));
      if Switch = '/RESTARTAPPLICATIONS' then
        Result := True
      else if Switch = '/NORESTARTAPPLICATIONS' then
        Result := False;
    end;
  end;
  Result := Result and (FindWindowByClassName(StudioWindowClass) = 0);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  UserData: String;
begin
  UserData := ExpandConstant('{localappdata}\ArcDeck');
  if (CurUninstallStep = usUninstall) and not UninstallSilent and DirExists(UserData) then
    DeleteUserData := MsgBox('是否保留 ArcDeck 用户数据？' + #13#10 + UserData + #13#10 +
      '选择“否”将删除设置、备份和缓存。', mbConfirmation, MB_YESNO or MB_DEFBUTTON1) = IDNO;

  if (CurUninstallStep = usPostUninstall) and DeleteUserData and DirExists(UserData) then
    if not DelTree(UserData, True, True, True) then
      MsgBox('部分 ArcDeck 用户数据无法删除。请关闭正在使用这些文件的程序，再手动清理：' + #13#10 + UserData,
        mbError, MB_OK);
end;
