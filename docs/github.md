## 11. 发布到 GitHub

### 仓库里放什么

**只放源码，不放 `dist/`。** GitHub 有两条硬限制：

| 限制 | 数值 | 影响 |
|---|---|---|
| 单个文件上限 | 100 MB | `黑爵AK980MAX驱动.exe` 约 188 MB，**推不上去**（网页上传与 git push 都会被拒） |
| 仓库建议体积 | < 1 GB | 整个运行时 269 MB，多版本累积很快超限 |

仓库内容（约 1 MB）：

```
app/  electron/  config/  tools/  docs/  build/app.ico
README.md  package.json  .gitignore
```

`build/rcedit-x64.exe`（1.3 MB 第三方工具）与各尺寸 PNG 已在 `.gitignore` 中排除，需要时重新下载/生成即可。

### 程序怎么给用户

把运行时**打包成 zip，作为 Release 附件**上传。Release 附件单文件上限 2 GB，且不占仓库体积：

```powershell
# 打包前先清掉运行数据
Remove-Item "dist\AK980MAX-Driver\userdata" -Recurse -Force -ErrorAction SilentlyContinue
Compress-Archive -Path "dist\AK980MAX-Driver" -DestinationPath "AK980MAX-Driver-v1.0.0-win-x64.zip"
```

然后 GitHub → Releases → Draft a new release → 上传该 zip。压缩后约 110 MB。

想给下载页面加个校验，可以顺带生成：

```powershell
Get-FileHash "AK980MAX-Driver-v1.0.0-win-x64.zip" -Algorithm SHA256
```

### 完整流程

```bash
git init
git add .
git commit -m "feat: AK980 MAX V2 本地配置客户端"
git branch -M main
git remote add origin https://github.com/<用户名>/<仓库名>.git
git push -u origin main
```

如果之前误把 `dist/` 提交过，需要从历史里移除（否则 100 MB 限制仍会挡住后续推送）：

```bash
git rm -r --cached dist
git commit -m "chore: 移除构建产物"
```

> 注意：`.gitignore` 只对之后的提交生效，已经被 git 跟踪的文件不会自动忽略。

### 顺带说明

- 打包内含 Electron 运行时（MIT 许可），发布时建议在 README 注明“内置 Electron v33.2.0，遵循 MIT 协议”。
- 界面与图标使用了黑爵（AJAZZ）品牌标识。若仓库公开，建议在 README 写明“个人非商业用途、与厂商无隶属关系”，避免商标误会。
- 想自动化，可以后续加 GitHub Actions：在 Windows runner 上跑 `npm i` + 组装 `resources/app` + `Compress-Archive`，然后自动挂到 Release。
